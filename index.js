const express = require("express");
const crypto = require("crypto");
const jwt = require("jsonwebtoken");
const { Pool } = require("pg");
const sgMail = require("@sendgrid/mail");

const app = express();
app.use(express.json({ type: "*/*" }));

const PORT = process.env.PORT || 10000;
const JWT_SECRET = process.env.JWT_SECRET || "CHANGE_ME";
const DATABASE_URL = process.env.DATABASE_URL;

const SENDGRID_API_KEY = process.env.SENDGRID_API_KEY;
const MAIL_FROM = process.env.MAIL_FROM;
const MAIL_FROM_NAME = process.env.MAIL_FROM_NAME || "LinkBlock";

if (SENDGRID_API_KEY) sgMail.setApiKey(SENDGRID_API_KEY);

const pool = new Pool({
  connectionString: DATABASE_URL,
  ssl: DATABASE_URL && DATABASE_URL.includes("render.com")
    ? { rejectUnauthorized: false }
    : undefined,
});

function generateSerial() {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const chunk = (n) =>
    Array.from(crypto.randomBytes(n))
      .map((b) => alphabet[b % alphabet.length])
      .join("");
  return `LB-${chunk(4)}-${chunk(4)}-${chunk(4)}`;
}

async function ensureSchema() {
  await pool.query(`
    create table if not exists licenses (
      serial text primary key,
      order_id bigint not null,
      customer_email text,
      status text not null default 'active',
      period_end timestamptz not null,
      created_at timestamptz not null default now()
    );
  `);
}
ensureSchema()
  .then(() => console.log("DB schema OK"))
  .catch((e) => console.error("DB schema error:", e));

async function sendSerialMail(to, serial, periodEndIso) {
  if (!SENDGRID_API_KEY || !MAIL_FROM) {
    console.log("Mail not configured. Skip sending mail.");
    return;
  }
  const msg = {
    to,
    from: { email: MAIL_FROM, name: MAIL_FROM_NAME },
    subject: "【LinkBlock】シリアルコードのご案内",
    text:
`ご購入ありがとうございます。

あなたのシリアルコード：
${serial}

有効期限：
${periodEndIso}

アプリの初回起動で上記シリアルを入力してください。`,
  };
  await sgMail.send(msg);
  console.log("serial mail sent to:", to);
}

app.get("/", (req, res) => res.send("LinkBlock API is running"));

app.post("/shopify/paid", async (req, res) => {
  try {
    const order = req.body;
    console.log("Shopify webhook received. order_id:", order?.id, "email:", order?.email);

    const existing = await pool.query(
      `select serial from licenses where order_id=$1 limit 1`,
      [order.id]
    );
    if (existing.rows.length) {
      console.log("serial already exists for this order:", existing.rows[0].serial);
      return res.status(200).send("OK");
    }

    const serial = generateSerial();
    const periodEnd = new Date(Date.now() + 31 * 24 * 60 * 60 * 1000);

    await pool.query(
      `insert into licenses(serial, order_id, customer_email, status, period_end)
       values($1, $2, $3, 'active', $4)`,
      [serial, order.id, order.email || null, periodEnd]
    );

    console.log("generated+saved serial:", serial, "period_end:", periodEnd.toISOString());

    // ★ここでメール送信
    await sendSerialMail(order.email, serial, periodEnd.toISOString());

    return res.status(200).send("OK");
  } catch (e) {
    console.error("webhook error:", e);
    return res.status(500).send("ERROR");
  }
});

app.post("/api/v1/activate", async (req, res) => {
  try {
    const { serial } = req.body || {};
    if (!serial) return res.status(400).json({ ok: false, message: "serial required" });

    const { rows } = await pool.query(
      `select serial, status, period_end from licenses where serial=$1`,
      [serial]
    );
    if (!rows.length) return res.status(401).json({ ok: false, message: "invalid serial" });

    const lic = rows[0];
    const now = new Date();
    if (lic.status !== "active" || new Date(lic.period_end) <= now) {
      return res.status(403).json({ ok: false, message: "expired" });
    }

    const token = jwt.sign({ serial: lic.serial }, JWT_SECRET, { expiresIn: "24h" });
    return res.json({ ok: true, token, period_end: lic.period_end });
  } catch (e) {
    console.error("activate error:", e);
    return res.status(500).json({ ok: false });
  }
});

app.get("/api/v1/me", async (req, res) => {
  try {
    const auth = req.headers.authorization || "";
    const m = auth.match(/^Bearer (.+)$/);
    if (!m) return res.status(401).json({ ok: false });

    const payload = jwt.verify(m[1], JWT_SECRET);
    const serial = payload.serial;

    const { rows } = await pool.query(
      `select status, period_end from licenses where serial=$1`,
      [serial]
    );
    if (!rows.length) return res.status(401).json({ ok: false });

    const lic = rows[0];
    const now = new Date();
    const active = lic.status === "active" && new Date(lic.period_end) > now;

    return res.json({ ok: active, serial, status: lic.status, period_end: lic.period_end });
  } catch {
    return res.status(401).json({ ok: false });
  }
});

app.listen(PORT, () => console.log("Server running on port " + PORT));

const express = require("express");
const app = express();

app.use(express.json());

app.get("/", (req, res) => {
  res.send("LinkBlock API is running");
});

app.post("/shopify/paid", (req, res) => {
  console.log("Shopify webhook received");
  res.status(200).send("OK");
});

app.post("/check-serial", (req, res) => {
  const { serial } = req.body;
  if (serial) {
    return res.json({ ok: true });
  }
  res.status(400).json({ ok: false });
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log("Server running on port " + PORT);
});

require("dotenv").config();
const express = require("express");

const app = express();
app.use(express.json());

const PORT = process.env.PORT || 3000;
const VERIFY_TOKEN = process.env.VERIFY_TOKEN;

// Meta webhook verification (GET)
app.get("/webhook", (req, res) => {
  const mode = req.query["hub.mode"];
  const token = req.query["hub.verify_token"];
  const challenge = req.query["hub.challenge"];

  if (mode === "subscribe" && token === VERIFY_TOKEN) {
    console.log("Webhook verified successfully!");
    return res.status(200).send(challenge);
  }

  console.log("Webhook verification failed");
  return res.sendStatus(403);
});

// Receive webhook events (POST)
app.post("/webhook", (req, res) => {
  const body = req.body;

  console.log("Webhook event received:");
  console.log(JSON.stringify(body, null, 2));

  // WhatsApp Cloud API webhook
  if (body.object === "whatsapp_business_account") {
    for (const entry of body.entry || []) {
      for (const change of entry.changes || []) {
        if (change.field === "messages") {
          const value = change.value;

          for (const message of value.messages || []) {
            console.log("Incoming WhatsApp message:");
            console.log("From:", message.from);
            console.log("Message:", message.text?.body || message.type);
          }
        }
      }
    }

    return res.sendStatus(200);
  }

  // Other Meta webhook events
  return res.sendStatus(404);
});

app.get("/", (req, res) => {
  res.send("Meta webhook server is running");
});

app.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
});

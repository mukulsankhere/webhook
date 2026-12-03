
require("dotenv").config();

const express = require("express");
const crypto = require("crypto");

const app = express();
const PORT = process.env.PORT || 3000;

const VERIFY_TOKEN = process.env.VERIFY_TOKEN;
const APP_SECRET = process.env.META_APP_SECRET;

// GET: Verify webhook with Meta
app.get("/webhook", (req, res) => {
  const mode = req.query["hub.mode"];
  const token = req.query["hub.verify_token"];
  const challenge = req.query["hub.challenge"];

  if (mode === "subscribe" && token === VERIFY_TOKEN) {
    return res.status(200).send(challenge);
  }

  return res.sendStatus(403);
});

// POST: Receive WhatsApp messages
app.post(
  "/webhook",
  express.raw({ type: "application/json" }),
  (req, res) => {
    const signature = req.get("X-Hub-Signature-256");

    if (!signature || !APP_SECRET || !Buffer.isBuffer(req.body)) {
      return res.sendStatus(400);
    }

    const expected =
      "sha256=" +
      crypto
        .createHmac("sha256", APP_SECRET)
        .update(req.body)
        .digest("hex");

    const receivedBuffer = Buffer.from(signature);
    const expectedBuffer = Buffer.from(expected);

    if (
      receivedBuffer.length !== expectedBuffer.length ||
      !crypto.timingSafeEqual(receivedBuffer, expectedBuffer)
    ) {
      return res.sendStatus(401);
    }

    let body;

    try {
      body = JSON.parse(req.body.toString("utf8"));
    } catch {
      return res.sendStatus(400);
    }

    // WhatsApp webhook events
    if (body.object === "whatsapp_business_account") {
      for (const entry of body.entry || []) {
        for (const change of entry.changes || []) {
          if (change.field !== "messages") continue;

          const value = change.value;

          for (const message of value.messages || []) {
            const sender = message.from;
            const messageId = message.id;
            const messageType = message.type;

            const contact = (value.contacts || []).find(
              (c) => c.wa_id === sender
            );

            const name = contact?.profile?.name || "Unknown";

            let messageText = "";

            if (message.type === "text") {
              messageText = message.text?.body || "";
            } else if (message.type === "image") {
              messageText = "[Image message]";
            } else if (message.type === "audio") {
              messageText = "[Audio message]";
            } else if (message.type === "video") {
              messageText = "[Video message]";
            } else {
              messageText = `[${message.type} message]`;
            }

            console.log("New WhatsApp Message");
            console.log("Name:", name);
            console.log("Phone:", sender);
            console.log("Message:", messageText);
            console.log("Message ID:", messageId);
            console.log("Type:", messageType);
            console.log("----------------------");

            // TODO: Save this data to your database
            // TODO: Send message to your AI Agent
          }

          // Delivery/read status updates
          for (const status of value.statuses || []) {
            console.log("Message status:", status.status);
            console.log("Message ID:", status.id);
            console.log("Recipient:", status.recipient_id);
          }
        }
      }

      return res.sendStatus(200);
    }

    return res.sendStatus(404);
  }
);

app.get("/", (req, res) => {
  res.send("WhatsApp webhook is running");
});

app.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
});

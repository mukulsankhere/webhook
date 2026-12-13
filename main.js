
require("dotenv").config();

const express = require("express");
const crypto = require("crypto");
const fs = require("fs/promises");
const path = require("path");

const app = express();

const PORT = process.env.PORT || 3000;
const VERIFY_TOKEN = process.env.VERIFY_TOKEN;
const META_APP_SECRET = process.env.META_APP_SECRET;
const WHATSAPP_ACCESS_TOKEN = process.env.WHATSAPP_ACCESS_TOKEN;
const GRAPH_API_VERSION = process.env.GRAPH_API_VERSION;

const MEDIA_DIR = path.join(__dirname, "media");

const MEDIA_TYPES = [
  "image",
  "video",
  "audio",
  "document",
  "sticker"
];

// Meta webhook verification
app.get("/webhook", (req, res) => {
  const mode = req.query["hub.mode"];
  const token = req.query["hub.verify_token"];
  const challenge = req.query["hub.challenge"];

  if (mode === "subscribe" && token === VERIFY_TOKEN) {
    console.log("Webhook verified successfully!");
    return res.status(200).send(challenge);
  }

  return res.sendStatus(403);
});

// Download actual WhatsApp media
async function downloadMedia(media, messageId) {
  if (!media?.id) return null;

  if (
    !WHATSAPP_ACCESS_TOKEN ||
    !GRAPH_API_VERSION
  ) {
    console.log("Media download credentials are missing.");
    return null;
  }

  try {
    // First request: retrieve media URL
    const metadataResponse = await fetch(
      `https://graph.facebook.com/${GRAPH_API_VERSION}/${media.id}`,
      {
        headers: {
          Authorization: `Bearer ${WHATSAPP_ACCESS_TOKEN}`
        }
      }
    );

    if (!metadataResponse.ok) {
      throw new Error(
        `Media metadata error: ${metadataResponse.status} ${await metadataResponse.text()}`
      );
    }

    const metadata = await metadataResponse.json();

    // Second request: download actual media
    const fileResponse = await fetch(metadata.url, {
      headers: {
        Authorization: `Bearer ${WHATSAPP_ACCESS_TOKEN}`
      }
    });

    if (!fileResponse.ok) {
      throw new Error(`Media download failed: ${fileResponse.status}`);
    }

    const buffer = Buffer.from(await fileResponse.arrayBuffer());

    await fs.mkdir(MEDIA_DIR, { recursive: true });

    const extension = {
      "image/jpeg": ".jpg",
      "image/png": ".png",
      "video/mp4": ".mp4",
      "audio/ogg": ".ogg",
      "audio/mpeg": ".mp3",
      "application/pdf": ".pdf"
    }[metadata.mime_type] || "";

    const filename =
      `${messageId.replace(/[^a-zA-Z0-9_-]/g, "_")}${extension}`;

    const filepath = path.join(MEDIA_DIR, filename);

    await fs.writeFile(filepath, buffer);

    console.log("Media downloaded:", filepath);

    return {
      mediaId: media.id,
      mimeType: metadata.mime_type,
      fileSize: buffer.length,
      filename,
      filepath
    };

  } catch (error) {
    console.error("Media download error:", error.message);
    return {
      mediaId: media.id,
      error: error.message
    };
  }
}

// Process incoming messages
async function processMessage(message, contacts, metadata) {
  const type = message.type;

  const contact = (contacts || []).find(
    item => item.wa_id === message.from
  );

  const media = MEDIA_TYPES.includes(type)
    ? await downloadMedia(message[type], message.id)
    : null;

  const extractedData = {
    event: "incoming_message",
    sender: message.from,
    senderName: contact?.profile?.name || null,
    messageId: message.id,
    timestamp: message.timestamp,
    messageType: type,

    // All type-specific message data
    content: message[type] || null,

    // Media information and downloaded file
    media,

    // Reply / forwarded message information
    context: message.context || null,

    // Ad referral information, if present
    referral: message.referral || null,

    // Original complete message
    raw: message,

    businessPhoneNumber: metadata?.display_phone_number || null,
    phoneNumberId: metadata?.phone_number_id || null
  };

  console.log(
    "\n========== INCOMING WHATSAPP MESSAGE =========="
  );

  console.log(JSON.stringify(extractedData, null, 2));

  console.log("================================================\n");

  // Add database storage here when ready.
}

// Process webhook events
async function processWebhook(body) {
  for (const entry of body.entry || []) {
    for (const change of entry.changes || []) {
      const value = change.value || {};

      if (change.field !== "messages") {
        console.log("Other Meta event:", change.field);
        console.log(JSON.stringify(value, null, 2));
        continue;
      }

      // Incoming messages
      for (const message of value.messages || []) {
        await processMessage(
          message,
          value.contacts,
          value.metadata
        );
      }

      // Delivery and read status updates
      for (const status of value.statuses || []) {
        console.log("\n========== MESSAGE STATUS ==========");

        console.log(JSON.stringify({
          messageId: status.id,
          recipient: status.recipient_id,
          status: status.status,
          timestamp: status.timestamp,
          conversation: status.conversation || null,
          pricing: status.pricing || null,
          errors: status.errors || []
        }, null, 2));

        console.log("====================================\n");
      }

      // Other event details
      if (value.errors) {
        console.log("Webhook errors:", JSON.stringify(value.errors, null, 2));
      }
    }
  }
}

// Receive and validate raw webhook body
app.post(
  "/webhook",
  express.raw({ type: "application/json" }),
  (req, res) => {
    const signature = req.get("X-Hub-Signature-256");

    if (
      !META_APP_SECRET ||
      !signature ||
      !signature.startsWith("sha256=")
    ) {
      return res.sendStatus(401);
    }

    const expected =
      "sha256=" +
      crypto
        .createHmac("sha256", META_APP_SECRET)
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

    if (body.object !== "whatsapp_business_account") {
      return res.sendStatus(404);
    }

    // Respond immediately to Meta, process asynchronously.
    res.sendStatus(200);

    processWebhook(body).catch(error => {
      console.error("Webhook processing error:", error);
    });
  }
);

app.get("/", (req, res) => {
  res.send("WhatsApp webhook is running successfully.");
});

app.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
});

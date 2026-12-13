
require("dotenv").config();

const express = require("express");
const crypto = require("crypto");
const fs = require("fs/promises");
const path = require("path");

const app = express();

// =====================================================
// 1. CONFIGURATION
// =====================================================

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

// =====================================================
// 2. LOGGING
// =====================================================

function log(title, data = null) {
  console.log(`\n[${new Date().toISOString()}] ${title}`);

  if (data !== null) {
    console.log(
      typeof data === "string"
        ? data
        : JSON.stringify(data, null, 2)
    );
  }
}

// =====================================================
// 3. HEALTH CHECK
// =====================================================

app.get("/", (req, res) => {
  log("[SERVER] Health check requested");

  res.status(200).send(
    "WhatsApp webhook is running successfully."
  );
});

// =====================================================
// 4. META WEBHOOK VERIFICATION
// =====================================================

app.get("/webhook", (req, res) => {
  log("[META] GET verification request received", {
    mode: req.query["hub.mode"],
    challengeReceived: Boolean(req.query["hub.challenge"])
  });

  const mode = req.query["hub.mode"];
  const token = req.query["hub.verify_token"];
  const challenge = req.query["hub.challenge"];

  if (
    mode === "subscribe" &&
    VERIFY_TOKEN &&
    token === VERIFY_TOKEN &&
    challenge
  ) {
    log("[META] WEBHOOK VERIFICATION SUCCESSFUL");

    return res.status(200).send(challenge);
  }

  log("[META] WEBHOOK VERIFICATION FAILED");

  return res.sendStatus(403);
});

// =====================================================
// 5. VERIFY META REQUEST SIGNATURE
// =====================================================

function verifySignature(rawBody, signature) {
  if (
    !META_APP_SECRET ||
    !signature ||
    !Buffer.isBuffer(rawBody)
  ) {
    return false;
  }

  const expected =
    "sha256=" +
    crypto
      .createHmac("sha256", META_APP_SECRET)
      .update(rawBody)
      .digest("hex");

  const receivedBuffer = Buffer.from(signature);
  const expectedBuffer = Buffer.from(expected);

  return (
    receivedBuffer.length === expectedBuffer.length &&
    crypto.timingSafeEqual(
      receivedBuffer,
      expectedBuffer
    )
  );
}

// =====================================================
// 6. DOWNLOAD WHATSAPP MEDIA
// =====================================================

async function downloadMedia(media, messageId) {
  if (!media?.id) {
    return null;
  }

  if (!WHATSAPP_ACCESS_TOKEN || !GRAPH_API_VERSION) {
    log("[MEDIA] Download credentials missing");

    return null;
  }

  try {
    log("[MEDIA] Requesting media metadata", {
      mediaId: media.id
    });

    // Get media metadata
    const metadataResponse = await fetch(
      `https://graph.facebook.com/${GRAPH_API_VERSION}/${media.id}`,
      {
        headers: {
          Authorization: `Bearer ${WHATSAPP_ACCESS_TOKEN}`
        }
      }
    );

    if (!metadataResponse.ok) {
      const errorText = await metadataResponse.text();

      throw new Error(
        `Metadata request failed: ${metadataResponse.status} ${errorText}`
      );
    }

    const metadata = await metadataResponse.json();

    if (!metadata.url) {
      throw new Error("Media download URL not received");
    }

    // Download actual media file
    const fileResponse = await fetch(metadata.url, {
      headers: {
        Authorization: `Bearer ${WHATSAPP_ACCESS_TOKEN}`
      }
    });

    if (!fileResponse.ok) {
      throw new Error(
        `Media download failed: ${fileResponse.status}`
      );
    }

    const buffer = Buffer.from(
      await fileResponse.arrayBuffer()
    );

    await fs.mkdir(MEDIA_DIR, { recursive: true });

    const extensions = {
      "image/jpeg": ".jpg",
      "image/png": ".png",
      "image/webp": ".webp",
      "video/mp4": ".mp4",
      "audio/ogg": ".ogg",
      "audio/mpeg": ".mp3",
      "audio/mp4": ".m4a",
      "application/pdf": ".pdf"
    };

    const extension =
      extensions[metadata.mime_type] || "";

    const safeMessageId = String(messageId || media.id)
      .replace(/[^a-zA-Z0-9_-]/g, "_");

    const filename = `${safeMessageId}_${media.id}${extension}`;

    const filepath = path.join(MEDIA_DIR, filename);

    await fs.writeFile(filepath, buffer);

    const result = {
      mediaId: media.id,
      mimeType: metadata.mime_type,
      fileSize: buffer.length,
      filename,
      filepath
    };

    log("[MEDIA] DOWNLOAD SUCCESSFUL", result);

    return result;

  } catch (error) {
    log("[MEDIA] DOWNLOAD FAILED", error.message);

    return {
      mediaId: media.id,
      error: error.message
    };
  }
}

// =====================================================
// 7. PROCESS WHATSAPP MESSAGE
// =====================================================

async function processMessage(
  message,
  contacts,
  metadata,
  eventName = "incoming_message"
) {
  const type = message.type;

  const contact = (contacts || []).find(
    item => item.wa_id === message.from
  );

  log(`[MESSAGE] ${eventName.toUpperCase()}`, {
    sender: message.from || null,
    senderName: contact?.profile?.name || null,
    messageId: message.id || null,
    messageType: type || null,
    timestamp: message.timestamp || null
  });

  const media = MEDIA_TYPES.includes(type)
    ? await downloadMedia(message[type], message.id)
    : null;

  const extractedData = {
    event: eventName,
    sender: message.from || null,
    senderName: contact?.profile?.name || null,
    messageId: message.id || null,
    timestamp: message.timestamp || null,
    messageType: type || null,
    content: message[type] || null,
    media,
    context: message.context || null,
    referral: message.referral || null,
    raw: message,
    businessPhoneNumber:
      metadata?.display_phone_number || null,
    phoneNumberId:
      metadata?.phone_number_id || null
  };

  log("[MESSAGE] COMPLETE MESSAGE DETAILS", extractedData);
}

// =====================================================
// 8. PROCESS WHATSAPP MESSAGE STATUSES
// =====================================================

function processStatuses(statuses) {
  for (const status of statuses || []) {
    log("[MESSAGE STATUS] OUTGOING MESSAGE UPDATE", {
      messageId: status.id || null,
      recipient: status.recipient_id || null,
      status: status.status || null,
      timestamp: status.timestamp || null,
      conversation: status.conversation || null,
      pricing: status.pricing || null,
      errors: status.errors || []
    });
  }
}

// =====================================================
// 9. PROCESS WEBHOOK EVENTS
// =====================================================

async function processWebhook(body) {
  for (const entry of body.entry || []) {
    for (const change of entry.changes || []) {
      const value = change.value || {};
      const field = change.field;

      log("[WEBHOOK] EVENT FIELD", field);

      switch (field) {

        // ---------------------------------------------
        // Incoming messages and Cloud API statuses
        // ---------------------------------------------

        case "messages": {
          for (const message of value.messages || []) {
            await processMessage(
              message,
              value.contacts,
              value.metadata,
              "incoming_message"
            );
          }

          processStatuses(value.statuses);

          if (value.errors) {
            log("[WEBHOOK] META ERRORS", value.errors);
          }

          break;
        }

        // ---------------------------------------------
        // Messages sent manually from WhatsApp Business
        // App, when coexistence supports this event
        // ---------------------------------------------

        case "smb_message_echoes": {
          log(
            "[WHATSAPP BUSINESS APP] MESSAGE ECHO RECEIVED",
            value
          );

          // Log message objects if included in the payload.
          // Keep the original payload above for inspection.
          const echoMessages =
            value.message_echoes ||
            value.messages ||
            [];

          if (Array.isArray(echoMessages)) {
            for (const message of echoMessages) {
              await processMessage(
                message,
                value.contacts,
                value.metadata,
                "business_app_message_echo"
              );
            }
          }

          break;
        }

        // ---------------------------------------------
        // Business App state synchronization
        // ---------------------------------------------

        case "smb_app_state_sync": {
          log(
            "[WHATSAPP BUSINESS APP] STATE SYNC EVENT",
            value
          );

          break;
        }

        // ---------------------------------------------
        // Any other Meta webhook event
        // ---------------------------------------------

        default: {
          log("[WEBHOOK] OTHER META EVENT", {
            field,
            value
          });
        }
      }
    }
  }
}

// =====================================================
// 10. RECEIVE AND VERIFY WEBHOOK REQUEST
// =====================================================

app.post(
  "/webhook",
  express.raw({
    type: "application/json",
    limit: "10mb"
  }),
  (req, res) => {

    log("[WEBHOOK] POST REQUEST RECEIVED", {
      contentType: req.get("content-type"),
      contentLength: req.get("content-length"),
      signaturePresent: Boolean(
        req.get("X-Hub-Signature-256")
      )
    });

    // Confirm that raw body is available
    if (!Buffer.isBuffer(req.body)) {
      log("[WEBHOOK] INVALID REQUEST BODY");

      return res.sendStatus(400);
    }

    const signature = req.get("X-Hub-Signature-256");

    // Validate Meta signature
    if (!verifySignature(req.body, signature)) {
      log("[WEBHOOK] SIGNATURE VERIFICATION FAILED");

      return res.sendStatus(401);
    }

    log("[WEBHOOK] SIGNATURE VERIFIED SUCCESSFULLY");

    let body;

    // Parse JSON
    try {
      body = JSON.parse(req.body.toString("utf8"));
    } catch (error) {
      log("[WEBHOOK] INVALID JSON", error.message);

      return res.sendStatus(400);
    }

    // Verify WhatsApp webhook object
    if (body.object !== "whatsapp_business_account") {
      log("[WEBHOOK] UNKNOWN WEBHOOK OBJECT", body.object);

      return res.sendStatus(404);
    }

    // Log full request payload for debugging
    log("[WEBHOOK] COMPLETE META REQUEST PAYLOAD", body);

    // Acknowledge Meta
    res.sendStatus(200);

    log("[WEBHOOK] HTTP 200 RESPONSE SENT TO META");

    // Process events asynchronously
    processWebhook(body).catch(error => {
      log(
        "[WEBHOOK] PROCESSING ERROR",
        error.stack || error.message
      );
    });
  }
);

// =====================================================
// 11. SERVER START
// =====================================================

app.listen(PORT, () => {
  log("[SERVER] WHATSAPP WEBHOOK SERVER STARTED", {
    port: PORT,
    nodeVersion: process.version,
    environment: process.env.NODE_ENV || "production"
  });

  if (!VERIFY_TOKEN) {
    log("[CONFIG WARNING] VERIFY_TOKEN is missing");
  }

  if (!META_APP_SECRET) {
    log("[CONFIG WARNING] META_APP_SECRET is missing");
  }

  if (!WHATSAPP_ACCESS_TOKEN) {
    log("[CONFIG WARNING] WHATSAPP_ACCESS_TOKEN is missing");
  }

  if (!GRAPH_API_VERSION) {
    log("[CONFIG WARNING] GRAPH_API_VERSION is missing");
  }
});

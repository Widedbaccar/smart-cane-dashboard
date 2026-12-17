const express = require("express");
const path = require("path");
const app = express();

app.use(express.static(path.join(__dirname, "public")));
app.use(express.json());

// Pre-configured with your ThingSpeak channel (no .env file needed)
const CHANNEL_ID = process.env.TS_CHANNEL || "3619078";
const READ_API_KEY = process.env.TS_READ_KEY || "2IK5G00O3B3HMWK5";

let latestState = {
  connected: false,
  status: "WAITING_FOR_HARDWARE",
  lat: 36.8065,
  lon: 10.1815,
  mode: "WAITING",
  fixAge: 0,
  accuracy: 0,
  sos: false,
  updatedAt: null,
  history: []
};

let lastEntryId = null;
let sosAcknowledgedAt = null;
let clients = [];

function broadcast() {
  const payload = `data: ${JSON.stringify(latestState)}\n\n`;
  clients.forEach((res) => res.write(payload));
}

async function pollThingSpeak() {
  try {
    const url = `https://api.thingspeak.com/channels/${CHANNEL_ID}/feeds.json?api_key=${READ_API_KEY}&results=40`;
    const response = await fetch(url);
    if (!response.ok) return;

    const data = await response.json();
    const feeds = data.feeds || [];

    // Filter only valid coordinates (ignores empty/zero entries)
    const validFeeds = feeds.filter((f) => {
      const lat = parseFloat(f.field1);
      const lon = parseFloat(f.field2);
      return !isNaN(lat) && !isNaN(lon) && lat !== 0 && lon !== 0;
    });

    if (validFeeds.length === 0) {
      // No hardware data yet — stay cleanly in waiting mode
      latestState.connected = false;
      latestState.status = "WAITING_FOR_HARDWARE";
      return;
    }

    const latest = validFeeds[validFeeds.length - 1];
    const entryTime = new Date(latest.created_at).getTime();
    const mode = (latest.field3 || "LIVE").toString().toUpperCase();
    const isSos = mode.includes("SOS") && (!sosAcknowledgedAt || entryTime > sosAcknowledgedAt);

    latestState = {
      connected: true,
      status: "LIVE",
      lat: parseFloat(latest.field1),
      lon: parseFloat(latest.field2),
      mode,
      fixAge: parseInt(latest.field4, 10) || 0,
      accuracy: parseInt(latest.field5, 10) || 15,
      sos: isSos,
      updatedAt: latest.created_at,
      history: validFeeds.map((f) => [parseFloat(f.field1), parseFloat(f.field2)])
    };

    if (latest.entry_id !== lastEntryId) {
      lastEntryId = latest.entry_id;
      broadcast();
    }
  } catch (err) {
    // Silent auto-retry on next cycle if internet blips
    console.log("Waiting for network/ThingSpeak...", err.message);
  }
}

// Check ThingSpeak every 3 seconds automatically
setInterval(pollThingSpeak, 3000);
pollThingSpeak();

// Real-time push stream for the dashboard
app.get("/api/stream", (req, res) => {
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
  res.write(`data: ${JSON.stringify(latestState)}\n\n`);

  clients.push(res);
  req.on("close", () => {
    clients = clients.filter((c) => c !== res);
  });
});

// Fallback REST endpoint
app.get("/api/position", (req, res) => res.json(latestState));

// Acknowledge SOS alert from the caregiver dashboard
app.post("/api/ack-sos", (req, res) => {
  sosAcknowledgedAt = Date.now();
  latestState.sos = false;
  broadcast();
  res.json({ ok: true });
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Smart Cane Dashboard running at http://localhost:${PORT}`));
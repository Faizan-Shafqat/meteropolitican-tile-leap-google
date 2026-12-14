import express from "express"
import leapWebhookRouter from "./routes/leapWebhook.js"

const app = express()

app.use(express.json({ limit: "1mb"}))

import { OAuth2Client } from "google-auth-library";

app.get("/health", (req, res) => {
  res.status(200).json({
    message: "Server is running",
    leapTokenPresent: Boolean(process.env.LEAP_API_TOKEN),
    webhookSecretPresent: Boolean(process.env.WEBHOOK_SECRET),
  });
});

app.get("/google/login", (req, res) => {
  const clientId = process.env.GOOGLE_CLIENT_ID;
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET;
  
  // Dynamically determine http vs https based on if we are running locally or on DigitalOcean
  const protocol = req.hostname.includes("localhost") ? "http" : "https";
  const redirectUri = `${protocol}://${req.get('host')}/oauth2callback`;

  if (!clientId || !clientSecret) {
    return res.status(400).send("Error: GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET must be set in the environment.");
  }

  const client = new OAuth2Client(clientId, clientSecret, redirectUri);
  const authorizeUrl = client.generateAuthUrl({
    access_type: "offline",
    prompt: "consent",
    scope: [
      "https://www.googleapis.com/auth/datamanager",
      "https://www.googleapis.com/auth/cloud-platform"
    ],
  });
  res.redirect(authorizeUrl);
});

app.get("/oauth2callback", async (req, res) => {
  const code = req.query.code;
  if (!code) {
    return res.status(400).send("No authorization code returned from Google.");
  }

  const clientId = process.env.GOOGLE_CLIENT_ID;
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET;
  
  const protocol = req.hostname.includes("localhost") ? "http" : "https";
  const redirectUri = `${protocol}://${req.get('host')}/oauth2callback`;

  try {
    const client = new OAuth2Client(clientId, clientSecret, redirectUri);
    const { tokens } = await client.getToken(code);
    
    res.send(`
      <div style="font-family: sans-serif; padding: 40px; text-align: center;">
        <h2 style="color: #4CAF50;">✅ Success! Authentication Complete</h2>
        <p>Please copy the Refresh Token below and save it as your <b>GOOGLE_REFRESH_TOKEN</b> environment variable.</p>
        <div style="background: #f4f4f4; padding: 20px; border-radius: 8px; display: inline-block; word-break: break-all; max-width: 600px;">
          <code>${tokens.refresh_token}</code>
        </div>
      </div>
    `);
  } catch (error) {
    res.status(500).send("Failed to generate token: " + error.message);
  }
});

app.use("/webhook/leap", leapWebhookRouter);

app.post("/admin/backfill", async (req, res) => {
  const secret = req.query.key || req.headers["x-webhook-secret"];
  if (!process.env.WEBHOOK_SECRET || secret !== process.env.WEBHOOK_SECRET) {
    return res.status(401).json({ error: "Unauthorized" });
  }
  try {
    const { runSoldStageBackfill } = await import("./services/backfill.js");
    const validateOnly = req.query.validateOnly === "1";
    const summary = await runSoldStageBackfill({ validateOnly });
    return res.status(200).json({ ok: true, validateOnly, summary });
  } catch (err) {
    return res.status(500).json({
      ok: false,
      error: err.message,
    });
  }
});

app.get("/admin/awarded-report", async (req, res) => {
  const secret = req.query.key || req.headers["x-webhook-secret"];
  if (!process.env.WEBHOOK_SECRET || secret !== process.env.WEBHOOK_SECRET) {
    return res.status(401).json({ error: "Unauthorized" });
  }
  try {
    const { buildAwardedGclidReport } = await import(
      "./services/awardedReport.js"
    );
    const withinDays = Number(req.query.withinDays || 91);
    const onlyWithGclid = req.query.all !== "1";
    const report = await buildAwardedGclidReport({
      withinDays,
      onlyWithGclid,
    });
    return res.status(200).json({ ok: true, report });
  } catch (err) {
    return res.status(500).json({
      ok: false,
      error: err.message,
    });
  }
});

export default app
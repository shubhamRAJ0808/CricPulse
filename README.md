# CricPulse | India AI Open, Round 2
A mobile-first implementation of Krikbuzz Live. The demo simulates Australia batting first and India chasing at the MCG. It is fictional, uses no third-party live scores, and awards points only.

## Start the app

Use **Node.js 24** and internet access for the first dependency installation. This edition includes a compiled client in web/. Extract the whole project first. On Windows, double-click START-WINDOWS.bat. Alternatively, in a terminal in this folder run

    npm ci
    npm start

Open http://localhost:3000 in a browser. The terminal must stay open. Press Ctrl+C to stop. Run npm run build after changing the UI or shared cricket code. Do not open web/index.html directly. No separate database installation is needed. If port 3000 is busy, copy env.example to .env and change PORT.

1. Follow live play without an account. Select a ball or Replay to inspect earlier scores.
2. Choose Sign in, then Create account. Use demo-only credentials, not an existing password. Pick a range and lock the prediction. Wait for that over to finish and check Predictions and Leaderboard.
3. Join chat in another browser window. Try a polite message, then test rate limits. Chat is visible to every connected fan. No private messages.
4. In Ask Pulse, try "Who is the top scorer?", "Last over summary" or "Who will win?". The last question must be refused.
5. Disconnect for 15 seconds. Reconnect to see the missed deliveries, runs and wickets. On a supported browser, load once online over localhost or HTTPS before testing a fully offline reload.
6. Bell settings enable browser alerts. Use HTTPS and grant permission. Push delivery depends on the device and push service. Chrome and Firefox are recommended. Voice questions require browser speech recognition and microphone access. The browser may send audio to its speech service.

## Configure AI before judging

The default app runs immediately with deterministic commentary, a rule-based moderation filter and scorecard Q&A. **This fallback alone does not satisfy the hackathon LLM requirement.** Choose one model setup before submitting.

### Hosted provider
Copy env.example to .env, set LLM_API_KEY, LLM_URL and LLM_MODEL, then restart. Use a provider and model that support chat completions. The example is for a Groq-compatible endpoint. Verify your own provider's model access and quota. Never paste a secret into the frontend, repository or README. On a hosting service use its secret manager. A running demo may request roughly 30,000 commentary completions per day plus chat and questions. Set usage limits. Do not enter personal information in chat or questions. With a provider configured the server submits messages, questions and delivery facts to that provider.

### Local model via Docker Compose
If Docker with Compose is installed, stop any local copy using port 3000 and run

    docker compose up --build

The first launch pulls an Ollama model. Allow memory, disk, network and time for the model. The app uses a separate named data volume. To stop, run docker compose down. A slow or unavailable model falls back to local answers. The Compose configuration is supplied for convenience and needs validation on a Docker-capable machine.

### Verify the connection
Check provider logs, then inspect /api/matches/demo/balls?since=0 after several live deliveries. Look for generated=true on a delivery, indicating that a provider response passed validation. Initial history is bootstrapped with local lines. New deliveries are broadcast first. Valid model updates follow as commentary events. If the model is unavailable, the question is unsupported or a generated line fails checks, the app uses verified facts, a fallback line or a refusal. A configured key alone does not demonstrate successful model activity.

## Administrator and persistence

Set ADMIN_EMAIL and a long unique ADMIN_PASSWORD in server environment variables before the first login. Use an email no fan has registered. Sign in directly, then open Your account to simulate an extra delivery. User-supplied role values cannot create an administrator. There are no default administrator credentials. Sign out to revoke the current session. Tokens expire after seven days.

SQLite stores the match, chat, picks, accounts, VAPID keys and push endpoints. Keep DB_FILE on persistent storage. Set PUSH_CONTACT to a real mailto: address before production use. Never commit the database. For public production use add abuse monitoring, authentication throttling, session hardening and a retention policy. The demo retains all delivery records. Browser preferences, last known score and the session token live on the device.

## Public deployment checklist

Use **one always-on Node.js 24 process** behind HTTPS that supports HTTP Upgrade at /ws. A static frontend host cannot run this backend. No public deployment is included in this ZIP.

- Push the extracted source to your own repository without secrets. Build with npm ci && npm run build, start with npm start. The server binds 0.0.0.0 and respects PORT.
- Or build the supplied Dockerfile. Mount persistent storage at /data with write permission for the node user. When running without Docker, set DB_FILE to a writable mounted path such as /data/cricpulse.sqlite.
- Set the model and administrator secrets. Do not set LLM_LOCAL when using a remote key. Test a real completion, a blocked chat message, and a refusal.
- Check that the public base URL opens in an incognito window without a platform login. Confirm GET /api/health returns {"status":"ok"} and the demo advances with no browser connected.
- Run the public load test below using your own deployment and synchronized clocks. Check missed-ball replay. Test on a phone. Keep the server awake throughout judging.
- Submit your public URL and repository through the competition portal yourself. A private preview link is unsuitable for automated testing.

## Tests

    npm test
    npm run load
    npm run load -- https://your-own-deployment.example

npm test uses fresh temporary data. The local load test launches an isolated server on a random port, connects 50 native WebSocket clients, measures four deliveries for each client, then asks a reconnecting client to replay the last four before the next live ball. Measurements use wall-clock time minus the scheduled delivery time. Host and client clock differences affect remote results.

Read WALKTHROUGH.md for the API, invariants and interview demo.

## Assets

The night stadium is generated artwork. The flags come from flag-icons. Inter is self-hosted. Their applicable notices are in public/. Player names appear only in fictional match data.

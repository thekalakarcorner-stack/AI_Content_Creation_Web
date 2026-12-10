# PostPilot
Create once. Customize everywhere.

## Run locally
    npm install
    cp .env.example .env   # fill in values
    node --env-file=.env server.js

## Deploy on Render
1. Render dashboard → New → Blueprint → pick this repo.
2. Enter APP_PASSWORD, AI_API_KEY, AI_MODEL (and LinkedIn keys when ready).

## LinkedIn setup
1. Create an app at https://www.linkedin.com/developers/apps
2. Products tab: add "Share on LinkedIn" and "Sign In with LinkedIn using OpenID Connect".
3. Auth tab: add redirect URL https://YOUR-APP.onrender.com/auth/linkedin/callback
4. Put the Client ID and Client Secret in Render.

## AI provider
Any OpenAI-compatible chat API. Change AI_BASE_URL to switch providers.

## Status
Works: AI drafts per platform, editing, browser-saved drafts, LinkedIn text and JPG/PNG publishing.
Manual (copy and open): Instagram, X, Reddit, YouTube.
Not built yet: user accounts, database, video, Facebook, scheduling, billing.

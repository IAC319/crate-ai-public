# Crate AI Backend

A Node.js backend API that replaces Make.com for music recommendations, featuring GPT integration, Discogs API, and a learning database.

## Features

- Receives user music preferences from Mocha web app
- Generates taste fingerprints using GPT
- Fetches and ranks music tracks from Discogs
- Stores feedback for learning and improved recommendations
- Posts results back to Mocha

## Setup

1. Install Node.js (if not already installed)
2. Run `npm install` to install dependencies
3. Create a `.env` file in the project root with:
   ```
   OPENAI_API_KEY=your_openai_api_key_here
   DISCOGS_TOKEN=your_discogs_token_here
   ```
   - Get your OpenAI API key from https://platform.openai.com/api-keys
   - Get your Discogs token from https://www.discogs.com/settings/developers
4. Run `npm start` to start the server

## Database

Uses SQLite (`crate.db`) with the following tables:

- `taste_profiles`: Stores GPT-generated taste fingerprints
  - `id`, `user_id`, `fingerprint_json`, `created_at`
- `tracks`: Master table of tracks from Discogs
  - `id`, `discogs_id`, `artist`, `title`, `label`, `year`, `style`, `country`, `created_at`
- `feedback`: User likes/dislikes for learning
  - `id`, `user_id`, `taste_profile_id`, `track_id`, `value`, `created_at`

## API Endpoints

### POST /webhook/mocha
Replaces the Make.com workflow.

**Request Body:**
```json
{
  "userPreferences": { /* raw user inputs */ },
  "resultsUrl": "https://mocha-app.com/results",
  "userId": "optional-user-id"
}
```

**Process:**
1. GPT-1: Convert preferences to taste fingerprint JSON
2. Fetch ~200 Discogs candidates (4 random pages × 50 results)
3. Query internal liked tracks with similar fingerprints
4. GPT-2: Rank top 3 from combined candidates
5. POST results back to `resultsUrl` with `taste_profile_id`

### POST /feedback
Store user feedback for learning.

**Request Body:**
```json
{
  "userId": "user-id",
  "tasteProfileId": 123,
  "track": {
    "discogs_id": "12345",
    "artist": "Artist Name",
    "title": "Track Title",
    "label": "Label",
    "year": "2020",
    "style": "Electronic",
    "country": "US"
  },
  "value": 1  // 1 for like, -1 for dislike
}
```

## Development

Run `npm run dev` for development with nodemon.
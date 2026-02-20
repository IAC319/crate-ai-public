require('dotenv').config();

const express = require('express');
const sqlite3 = require('sqlite3').verbose();
const { OpenAI } = require('openai');
const axios = require('axios');

const app = express();
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// Initialize OpenAI
const openai = new OpenAI({
  apiKey: process.env.OPENAI_API_KEY,
});

// Initialize Discogs token
const discogsToken = process.env.DISCOGS_TOKEN;

// Initialize SQLite database
const db = new sqlite3.Database('./crate.db', (err) => {
  if (err) {
    console.error('Error opening database:', err.message);
  } else {
    console.log('Connected to the SQLite database.');
    initDatabase();
  }
});

// Initialize database tables
function initDatabase() {
  db.serialize(() => {
    db.run(`CREATE TABLE IF NOT EXISTS taste_profiles (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT,
      fingerprint_json TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )`);

    db.run(`CREATE TABLE IF NOT EXISTS tracks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      discogs_id TEXT UNIQUE,
      artist TEXT,
      title TEXT,
      label TEXT,
      year TEXT,
      style TEXT,
      country TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )`);

    db.run(`CREATE TABLE IF NOT EXISTS feedback (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT,
      taste_profile_id INTEGER,
      track_id INTEGER,
      value INTEGER,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (taste_profile_id) REFERENCES taste_profiles (id),
      FOREIGN KEY (track_id) REFERENCES tracks (id)
    )`);
  });
}

// POST /webhook/mocha
app.post('/webhook/mocha', async (req, res) => {
  try {
    const { userPreferences, resultsUrl, userId } = req.body;
    // Validate resultsUrl
    if (!resultsUrl || typeof resultsUrl !== 'string' || !resultsUrl.startsWith('http')) {
      return res.status(400).json({ error: 'Invalid or missing resultsUrl' });
    }

    // GPT #1: Convert preferences to taste fingerprint
    const fingerprint = await generateTasteFingerprint(userPreferences);

    // Save taste profile
    const tasteProfileId = await saveTasteProfile(userId, fingerprint);

    // Get Discogs candidates
    const discogsCandidates = await fetchDiscogsCandidates(fingerprint);

    // Get internal liked tracks (initially empty)
    const internalCandidates = await getInternalCandidates(fingerprint);

    // Combine candidates
    const allCandidates = [...discogsCandidates, ...internalCandidates];

    // GPT #2: Rank top 3
    const topTracks = await rankTopTracks(fingerprint, allCandidates);

    // Add taste_profile_id to response
    const response = {
      ...topTracks,
      taste_profile_id: tasteProfileId
    };

    // POST back to Mocha
    await axios.post(resultsUrl, response);

    res.status(200).json({ success: true });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// POST /feedback
app.post('/feedback', (req, res) => {
  const { userId, tasteProfileId, track, value } = req.body;

  // Insert track if not exists
  db.run(`INSERT OR IGNORE INTO tracks (discogs_id, artist, title, label, year, style, country) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [track.discogs_id, track.artist, track.title, track.label, track.year, track.style, track.country], function(err) {
      if (err) {
        return res.status(500).json({ error: err.message });
      }
      // Get track id
      db.get(`SELECT id FROM tracks WHERE discogs_id = ?`, [track.discogs_id], (err, row) => {
        if (err) {
          return res.status(500).json({ error: err.message });
        }
        const track_id = row.id;
        // Insert feedback
        db.run(`INSERT INTO feedback (user_id, taste_profile_id, track_id, value) VALUES (?, ?, ?, ?)`,
          [userId, tasteProfileId, track_id, value], function(err) {
            if (err) {
              return res.status(500).json({ error: err.message });
            }
            res.json({ id: this.lastID });
          });
      });
    });
});

// Helper functions (placeholders)
async function generateTasteFingerprint(preferences) {
  // Call GPT-1
  const prompt = `Convert these user music preferences into a Taste Fingerprint JSON object. The schema should include fields like Core_subgenre, Groove_bias, Era, Vocal_tolerance, etc. Preferences: ${JSON.stringify(preferences)}`;
  const response = await openai.chat.completions.create({
    model: 'gpt-3.5-turbo',
    messages: [{ role: 'user', content: prompt }],
  });
  return JSON.parse(response.choices[0].message.content);
}

async function saveTasteProfile(userId, fingerprint) {
  return new Promise((resolve, reject) => {
    db.run(`INSERT INTO taste_profiles (user_id, fingerprint_json) VALUES (?, ?)`,
      [userId, JSON.stringify(fingerprint)], function(err) {
        if (err) reject(err);
        else resolve(this.lastID);
      });
  });
}

async function fetchDiscogsCandidates(fingerprint) {
  const query = fingerprint.Core_subgenre || 'electronic';
  const params = {
    q: query,
    style: query,
    per_page: 1,
    token: discogsToken
  };

  try {
    const response = await axios.get('https://api.discogs.com/database/search', { params });
    const totalPages = response.data.pagination.pages;

    const randomPages = [];
    for (let i = 0; i < 4; i++) {
      randomPages.push(Math.floor(Math.random() * totalPages) + 1);
    }

    const candidates = [];
    for (const page of randomPages) {
      const res = await axios.get('https://api.discogs.com/database/search', { params: { ...params, per_page: 50, page } });
      for (const result of res.data.results) {
        candidates.push({
          discogs_id: result.id.toString(),
          artist: result.title.split(' - ')[0] || result.title,
          title: result.title.split(' - ')[1] || result.title,
          label: result.label ? result.label.join(', ') : '',
          year: result.year || '',
          style: result.style ? result.style.join(', ') : '',
          country: result.country || ''
        });
      }
    }
    return candidates;
  } catch (error) {
    console.error('Discogs API error:', error);
    return [];
  }
}

async function getInternalCandidates(fingerprint) {
  return new Promise((resolve, reject) => {
    db.all(`SELECT tp.fingerprint_json, t.* FROM feedback f JOIN taste_profiles tp ON f.taste_profile_id = tp.id JOIN tracks t ON f.track_id = t.id WHERE f.value = 1`, (err, rows) => {
      if (err) {
        reject(err);
        return;
      }
      const candidates = rows.filter(row => {
        try {
          const fp = JSON.parse(row.fingerprint_json);
          return fp.Core_subgenre === fingerprint.Core_subgenre;
        } catch {
          return false;
        }
      }).map(row => ({
        discogs_id: row.discogs_id,
        artist: row.artist,
        title: row.title,
        label: row.label,
        year: row.year,
        style: row.style,
        country: row.country
      }));
      resolve(candidates);
    });
  });
}

async function rankTopTracks(fingerprint, candidates) {
  // Call GPT-2 to rank top 3
  const prompt = `Based on this taste fingerprint: ${JSON.stringify(fingerprint)}, rank the top 3 tracks from these candidates: ${JSON.stringify(candidates)}. Return JSON with: { search_explanation: string, top_tracks: array of 3 track objects with artist, title, label, year, style, country, discogs_id }`;
  const response = await openai.chat.completions.create({
    model: 'gpt-3.5-turbo',
    messages: [{ role: 'user', content: prompt }],
  });
  return JSON.parse(response.choices[0].message.content);
}

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
});
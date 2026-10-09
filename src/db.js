const sqlite3 = require('sqlite3').verbose();
const path = require('path');

const dbPath = path.resolve(__dirname, '../database.sqlite');
const db = new sqlite3.Database(dbPath, (err) => {
  if (err) {
    console.error('❌ Failed to connect to SQLite database:', err.message);
  } else {
    console.log('✅ Connected to SQLite database:', dbPath);
  }
});

// Initialize database schema
db.serialize(() => {
  db.run(`
    CREATE TABLE IF NOT EXISTS donations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      reference_code TEXT UNIQUE NOT NULL,
      sender_bank_name TEXT NOT NULL,
      nickname TEXT NOT NULL,
      remark TEXT,
      amount REAL NOT NULL,
      final_words TEXT,
      preferred_channel TEXT DEFAULT 'whatsapp',
      email TEXT,
      whatsapp_number TEXT,
      telegram_id TEXT,
      status TEXT DEFAULT 'pending',
      raw_bank_alert TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      verified_at DATETIME
    )
  `);

  // Table to track processed email Message-IDs (prevents double-processing & allows scanning read emails)
  db.run(`
    CREATE TABLE IF NOT EXISTS processed_emails (
      message_id TEXT PRIMARY KEY,
      processed_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `);

  // Migrate existing databases if column missing
  db.run(`ALTER TABLE donations ADD COLUMN preferred_channel TEXT DEFAULT 'whatsapp'`, (err) => {
    // Ignore error if column already exists
  });

  // Indexes for fast lookup
  db.run(`CREATE INDEX IF NOT EXISTS idx_donations_ref ON donations(reference_code)`);
  db.run(`CREATE INDEX IF NOT EXISTS idx_donations_status ON donations(status)`);
});

// Helper for generating short, clean reference codes e.g. DON-8492
function generateReferenceCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let random = '';
  for (let i = 0; i < 4; i++) {
    random += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return `DON-${random}`;
}

// Database helper functions with Promises
const dbService = {
  createDonation: (data) => {
    return new Promise((resolve, reject) => {
      const referenceCode = generateReferenceCode();
      const preferredChannel = data.preferred_channel || 'whatsapp';
      const sql = `
        INSERT INTO donations (
          reference_code, sender_bank_name, nickname, remark,
          amount, final_words, preferred_channel, email, whatsapp_number, telegram_id, status
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending')
      `;
      const params = [
        referenceCode,
        data.sender_bank_name ? data.sender_bank_name.trim() : '',
        data.nickname ? data.nickname.trim() : '',
        data.remark ? data.remark.trim() : '',
        parseFloat(data.amount) || 0,
        data.final_words ? data.final_words.trim() : '',
        preferredChannel,
        data.email ? data.email.trim() : '',
        data.whatsapp_number ? data.whatsapp_number.trim() : '',
        data.telegram_id ? data.telegram_id.trim() : ''
      ];

      db.run(sql, params, function (err) {
        if (err) return reject(err);
        resolve({
          id: this.lastID,
          reference_code: referenceCode,
          ...data
        });
      });
    });
  },

  getDonationByReference: (referenceCode) => {
    return new Promise((resolve, reject) => {
      const sql = `SELECT * FROM donations WHERE reference_code = ? COLLATE NOCASE`;
      db.get(sql, [referenceCode], (err, row) => {
        if (err) return reject(err);
        resolve(row);
      });
    });
  },

  getDonationById: (id) => {
    return new Promise((resolve, reject) => {
      const sql = `SELECT * FROM donations WHERE id = ?`;
      db.get(sql, [id], (err, row) => {
        if (err) return reject(err);
        resolve(row);
      });
    });
  },

  verifyDonation: (idOrRef, rawAlert = null) => {
    return new Promise((resolve, reject) => {
      const isRef = typeof idOrRef === 'string' && idOrRef.startsWith('DON-');
      const condition = isRef ? 'reference_code = ?' : 'id = ?';
      const sql = `
        UPDATE donations 
        SET status = 'verified', 
            verified_at = CURRENT_TIMESTAMP,
            raw_bank_alert = COALESCE(?, raw_bank_alert)
        WHERE ${condition} AND status != 'verified'
      `;
      db.run(sql, [rawAlert, idOrRef], function (err) {
        if (err) return reject(err);
        if (this.changes === 0) {
          // Fetch existing to see if already verified or not found
          const fetchSql = `SELECT * FROM donations WHERE ${condition}`;
          db.get(fetchSql, [idOrRef], (fetchErr, row) => {
            if (fetchErr) return reject(fetchErr);
            return resolve({ updated: false, record: row });
          });
        } else {
          const fetchSql = `SELECT * FROM donations WHERE ${condition}`;
          db.get(fetchSql, [idOrRef], (fetchErr, row) => {
            if (fetchErr) return reject(fetchErr);
            return resolve({ updated: true, record: row });
          });
        }
      });
    });
  },

  rejectDonation: (idOrRef) => {
    return new Promise((resolve, reject) => {
      const isRef = typeof idOrRef === 'string' && idOrRef.startsWith('DON-');
      const condition = isRef ? 'reference_code = ?' : 'id = ?';
      const sql = `UPDATE donations SET status = 'rejected' WHERE ${condition}`;
      db.run(sql, [idOrRef], function (err) {
        if (err) return reject(err);
        resolve({ changes: this.changes });
      });
    });
  },

  // Public wall: all verified donations
  getPublicVerifiedDonations: () => {
    return new Promise((resolve, reject) => {
      const sql = `
        SELECT 
          id, reference_code, sender_bank_name, nickname,
          remark, amount, final_words, verified_at, created_at
        FROM donations
        WHERE status = 'verified'
        ORDER BY verified_at DESC, id DESC
      `;
      db.all(sql, [], (err, rows) => {
        if (err) return reject(err);
        resolve(rows || []);
      });
    });
  },

  // Summary statistics for dashboard top banners
  getSummaryStats: () => {
    return new Promise((resolve, reject) => {
      const sql = `
        SELECT 
          COUNT(CASE WHEN status = 'verified' THEN 1 END) as verified_count,
          COALESCE(SUM(CASE WHEN status = 'verified' THEN amount END), 0) as total_amount,
          COUNT(CASE WHEN status = 'pending' THEN 1 END) as pending_count
        FROM donations
      `;
      db.get(sql, [], (err, row) => {
        if (err) return reject(err);
        resolve(row);
      });
    });
  },

  // Admin list
  getAllDonations: (limit = 100) => {
    return new Promise((resolve, reject) => {
      const sql = `SELECT * FROM donations ORDER BY id DESC LIMIT ?`;
      db.all(sql, [limit], (err, rows) => {
        if (err) return reject(err);
        resolve(rows || []);
      });
    });
  },

  isEmailProcessed: (messageId) => {
    return new Promise((resolve, reject) => {
      if (!messageId) return resolve(false);
      db.get('SELECT 1 FROM processed_emails WHERE message_id = ?', [messageId], (err, row) => {
        if (err) return reject(err);
        resolve(!!row);
      });
    });
  },

  markEmailProcessed: (messageId) => {
    return new Promise((resolve, reject) => {
      if (!messageId) return resolve(false);
      db.run('INSERT OR IGNORE INTO processed_emails (message_id) VALUES (?)', [messageId], (err) => {
        if (err) return reject(err);
        resolve(true);
      });
    });
  }
};

module.exports = { db, dbService };


const sqlite3 = require('sqlite3').verbose();
const path = require('path');
const config = require('./config');

const dbPath = path.resolve(config.dataDir, 'database.sqlite');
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
      first_name TEXT,
      last_name TEXT,
      sender_bank_name TEXT NOT NULL,
      nickname TEXT NOT NULL,
      remark TEXT,
      amount REAL DEFAULT 0,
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

  // Migrate existing databases if columns missing
  db.run(`ALTER TABLE donations ADD COLUMN preferred_channel TEXT DEFAULT 'whatsapp'`, () => {});
  db.run(`ALTER TABLE donations ADD COLUMN first_name TEXT`, () => {});
  db.run(`ALTER TABLE donations ADD COLUMN last_name TEXT`, () => {});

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
      const firstName = data.first_name ? data.first_name.trim() : '';
      const lastName = data.last_name ? data.last_name.trim() : '';
      const fullName = (data.sender_bank_name || `${firstName} ${lastName}`).trim();
      const nickname = (data.nickname || firstName || fullName).trim();

      const sql = `
        INSERT INTO donations (
          reference_code, first_name, last_name, sender_bank_name, nickname, remark,
          amount, final_words, preferred_channel, email, whatsapp_number, telegram_id, status
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending')
      `;
      const params = [
        referenceCode,
        firstName,
        lastName,
        fullName,
        nickname,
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
          ...data,
          sender_bank_name: fullName,
          nickname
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

  verifyDonation: (idOrRef, options = {}) => {
    return new Promise((resolve, reject) => {
      const isRef = typeof idOrRef === 'string' && idOrRef.startsWith('DON-');
      const condition = isRef ? 'reference_code = ?' : 'id = ?';
      const rawAlert = typeof options === 'string' ? options : options.rawAlert;
      const amount = options.amount ? parseFloat(options.amount) : 0;
      const senderBankName = options.sender_bank_name || null;

      const sql = `
        UPDATE donations 
        SET status = 'verified', 
            verified_at = CURRENT_TIMESTAMP,
            amount = CASE WHEN ? > 0 THEN ? ELSE amount END,
            sender_bank_name = COALESCE(?, sender_bank_name),
            raw_bank_alert = COALESCE(?, raw_bank_alert)
        WHERE ${condition} AND status != 'verified'
      `;
      db.run(sql, [amount, amount, senderBankName, rawAlert, idOrRef], function (err) {
        if (err) return reject(err);
        const fetchSql = `SELECT * FROM donations WHERE ${condition}`;
        db.get(fetchSql, [idOrRef], (fetchErr, row) => {
          if (fetchErr) return reject(fetchErr);
          return resolve({ updated: true, record: row });
        });
      });
    });
  },

  // Merges repeat/subsequent bank transfers into an existing verified record (prevents duplicate rows)
  mergeAdditionalTransfer: (existingRef, { additionalAmount, senderBankName, rawAlert }) => {
    return new Promise((resolve, reject) => {
      const amount = parseFloat(additionalAmount) || 0;
      const sql = `
        UPDATE donations
        SET amount = amount + ?,
            sender_bank_name = COALESCE(?, sender_bank_name),
            verified_at = CURRENT_TIMESTAMP,
            raw_bank_alert = COALESCE(?, raw_bank_alert)
        WHERE reference_code = ? COLLATE NOCASE
      `;
      db.run(sql, [amount, senderBankName, rawAlert, existingRef], function (err) {
        if (err) return reject(err);
        dbService.getDonationByReference(existingRef).then(row => {
          resolve({ merged: true, record: row, additionalAmount: amount });
        }).catch(reject);
      });
    });
  },

  // Finds an existing verified donor matching either bank name (fuzzy/exact) or phone number
  findVerifiedDonor: ({ sender_bank_name, whatsapp_number }) => {
    return new Promise((resolve, reject) => {
      const sql = `SELECT * FROM donations WHERE status = 'verified' ORDER BY id ASC`;
      db.all(sql, [], (err, rows) => {
        if (err) return reject(err);
        if (!rows || rows.length === 0) return resolve(null);

        // 1. Check phone match if available
        if (whatsapp_number) {
          const cleanPhone = whatsapp_number.replace(/[^0-9]/g, '');
          const phoneMatch = rows.find(r => {
            if (!r.whatsapp_number) return false;
            const rPhone = r.whatsapp_number.replace(/[^0-9]/g, '');
            return rPhone === cleanPhone || (cleanPhone.length >= 10 && (rPhone.endsWith(cleanPhone) || cleanPhone.endsWith(rPhone)));
          });
          if (phoneMatch) return resolve(phoneMatch);
        }

        // 2. Check name match
        if (sender_bank_name) {
          const searchWords = sender_bank_name.toLowerCase().split(/\s+/).filter(w => w.length >= 2);
          const nameMatch = rows.find(r => {
            const dbName = (r.sender_bank_name || `${r.first_name || ''} ${r.last_name || ''}`).toLowerCase();
            const fn = (r.first_name || '').toLowerCase();
            const ln = (r.last_name || '').toLowerCase();

            if (fn && ln && searchWords.includes(fn) && searchWords.includes(ln)) return true;
            if (dbName && (dbName.includes(sender_bank_name.toLowerCase()) || sender_bank_name.toLowerCase().includes(dbName))) return true;

            const matchCount = searchWords.filter(w => dbName.includes(w)).length;
            return matchCount >= 2;
          });
          if (nameMatch) return resolve(nameMatch);
        }

        resolve(null);
      });
    });
  },

  deleteDonationByReference: (refCode) => {
    return new Promise((resolve, reject) => {
      db.run(`DELETE FROM donations WHERE reference_code = ? COLLATE NOCASE`, [refCode], function(err) {
        if (err) return reject(err);
        resolve({ changes: this.changes });
      });
    });
  },

  // Updates mutable donor fields while keeping bank name, amount & date IMMUTABLE
  updateTributeDetails: (refCode, { nickname, remark, final_words }) => {
    return new Promise((resolve, reject) => {
      const sql = `
        UPDATE donations
        SET nickname = COALESCE(?, nickname),
            remark = COALESCE(?, remark),
            final_words = COALESCE(?, final_words)
        WHERE reference_code = ? COLLATE NOCASE
      `;
      db.run(sql, [
        nickname !== undefined && nickname !== null ? nickname.trim() : null,
        remark !== undefined && remark !== null ? remark.trim() : null,
        final_words !== undefined && final_words !== null ? final_words.trim() : null,
        refCode
      ], function(err) {
        if (err) return reject(err);
        dbService.getDonationByReference(refCode).then(resolve).catch(reject);
      });
    });
  },

  // Auto-creates a verified donation for unpledged direct bank transfers
  createDirectVerifiedDonation: ({ sender_bank_name, amount, remark, rawAlert }) => {
    return new Promise((resolve, reject) => {
      const referenceCode = generateReferenceCode();
      const cleanSender = (sender_bank_name || 'Anonymous Bank Donor').trim();
      const cleanAmount = parseFloat(amount) || 0;
      const cleanRemark = (remark || 'Direct Bank Transfer').trim();
      const nickname = cleanSender;

      const parts = cleanSender.split(/\s+/);
      const firstName = parts[0] || cleanSender;
      const lastName = parts.slice(1).join(' ') || '';

      const sql = `
        INSERT INTO donations (
          reference_code, first_name, last_name, sender_bank_name, nickname, remark,
          amount, final_words, preferred_channel, status, verified_at, raw_bank_alert
        ) VALUES (?, ?, ?, ?, ?, ?, ?, '', 'direct', 'verified', CURRENT_TIMESTAMP, ?)
      `;

      db.run(sql, [
        referenceCode,
        firstName,
        lastName,
        cleanSender,
        nickname,
        cleanRemark,
        cleanAmount,
        rawAlert || 'Direct bank transfer without prior pledge'
      ], function(err) {
        if (err) return reject(err);
        dbService.getDonationByReference(referenceCode).then(resolve).catch(reject);
      });
    });
  },

  // Re-assigns a direct transfer to an existing pending pledge (e.g. if name was misspelled on form)
  reassignDirectDonation: (directRef, targetPendingRef) => {
    return new Promise(async (resolve, reject) => {
      try {
        const direct = await dbService.getDonationByReference(directRef);
        const target = await dbService.getDonationByReference(targetPendingRef);
        if (!direct || !target) {
          return resolve({ success: false, reason: 'Record not found' });
        }

        const updateSql = `
          UPDATE donations
          SET status = 'verified',
              verified_at = CURRENT_TIMESTAMP,
              amount = ?,
              sender_bank_name = ?,
              raw_bank_alert = ?
          WHERE reference_code = ?
        `;
        db.run(updateSql, [direct.amount, direct.sender_bank_name, direct.raw_bank_alert, targetPendingRef], function(err) {
          if (err) return reject(err);
          db.run(`DELETE FROM donations WHERE reference_code = ?`, [directRef], async () => {
            const updatedTarget = await dbService.getDonationByReference(targetPendingRef);
            resolve({ success: true, record: updatedTarget });
          });
        });
      } catch (err) {
        reject(err);
      }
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


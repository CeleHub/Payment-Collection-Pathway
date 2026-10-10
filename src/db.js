const path = require('path');
const config = require('./config');

const isPostgres = !!config.databaseUrl;

// Helper for generating short, clean reference codes e.g. DON-8492
function generateReferenceCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let random = '';
  for (let i = 0; i < 4; i++) {
    random += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return `DON-${random}`;
}

function formatRow(row) {
  if (!row) return null;
  return {
    ...row,
    amount: row.amount !== undefined && row.amount !== null ? parseFloat(row.amount) : 0
  };
}

let db = null;
let pool = null;
let authStorage = null;
let dbService = null;

if (isPostgres) {
  // ==========================================
  // NEON POSTGRESQL IMPLEMENTATION
  // ==========================================
  const { Pool } = require('pg');
  console.log('🐘 Initializing Cloud PostgreSQL connection (Neon DB)...');

  pool = new Pool({
    connectionString: config.databaseUrl,
    ssl: config.databaseUrl.includes('localhost') ? false : { rejectUnauthorized: false }
  });

  // Verify connection and create schema
  pool.query('SELECT NOW()')
    .then(() => {
      console.log('✅ Connected to Cloud PostgreSQL (Neon DB)!');
    })
    .catch((err) => {
      console.error('❌ Failed to connect to PostgreSQL:', err.message);
    });

  // Initialize PostgreSQL Schema
  const initPgSchema = async () => {
    try {
      await pool.query(`
        CREATE TABLE IF NOT EXISTS donations (
          id SERIAL PRIMARY KEY,
          reference_code VARCHAR(50) UNIQUE NOT NULL,
          first_name VARCHAR(100),
          last_name VARCHAR(100),
          sender_bank_name VARCHAR(150) NOT NULL,
          nickname VARCHAR(100) NOT NULL,
          remark TEXT,
          amount NUMERIC(12, 2) DEFAULT 0,
          final_words TEXT,
          preferred_channel VARCHAR(30) DEFAULT 'whatsapp',
          email VARCHAR(150),
          whatsapp_number VARCHAR(50),
          telegram_id VARCHAR(50),
          status VARCHAR(20) DEFAULT 'pending',
          raw_bank_alert TEXT,
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          verified_at TIMESTAMP
        );

        CREATE TABLE IF NOT EXISTS processed_emails (
          message_id VARCHAR(255) PRIMARY KEY,
          processed_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        );

        CREATE TABLE IF NOT EXISTS baileys_auth (
          key VARCHAR(255) PRIMARY KEY,
          value TEXT NOT NULL,
          updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        );

        CREATE TABLE IF NOT EXISTS system_logs (
          id SERIAL PRIMARY KEY,
          service VARCHAR(50) NOT NULL,
          level VARCHAR(20) DEFAULT 'info',
          message TEXT NOT NULL,
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        );

        CREATE INDEX IF NOT EXISTS idx_donations_ref ON donations(reference_code);
        CREATE INDEX IF NOT EXISTS idx_donations_status ON donations(status);
        CREATE INDEX IF NOT EXISTS idx_logs_service ON system_logs(service);
        CREATE INDEX IF NOT EXISTS idx_logs_id_desc ON system_logs(id DESC);
      `);
      console.log('✅ PostgreSQL tables verified & ready.');
    } catch (err) {
      console.error('❌ Error initializing PostgreSQL schema:', err.message);
    }
  };
  initPgSchema();

  authStorage = {
    get: async (key) => {
      try {
        const res = await pool.query('SELECT value FROM baileys_auth WHERE key = $1', [key]);
        return res.rows[0]?.value || null;
      } catch (err) {
        console.error(`[AuthStorage:PG:Get] Error for key "${key}":`, err.message);
        return null;
      }
    },
    set: async (key, value) => {
      try {
        await pool.query(`
          INSERT INTO baileys_auth (key, value, updated_at)
          VALUES ($1, $2, CURRENT_TIMESTAMP)
          ON CONFLICT (key) DO UPDATE
          SET value = EXCLUDED.value, updated_at = CURRENT_TIMESTAMP
        `, [key, value]);
      } catch (err) {
        console.error(`[AuthStorage:PG:Set] Error for key "${key}":`, err.message);
      }
    },
    remove: async (key) => {
      try {
        await pool.query('DELETE FROM baileys_auth WHERE key = $1', [key]);
      } catch (err) {
        console.error(`[AuthStorage:PG:Remove] Error for key "${key}":`, err.message);
      }
    }
  };

  dbService = {
    createDonation: async (data) => {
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
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, 'pending')
        RETURNING *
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

      const res = await pool.query(sql, params);
      return formatRow(res.rows[0]);
    },

    getDonationByReference: async (referenceCode) => {
      const sql = `SELECT * FROM donations WHERE LOWER(reference_code) = LOWER($1)`;
      const res = await pool.query(sql, [referenceCode]);
      return formatRow(res.rows[0]);
    },

    getDonationById: async (id) => {
      const sql = `SELECT * FROM donations WHERE id = $1`;
      const res = await pool.query(sql, [id]);
      return formatRow(res.rows[0]);
    },

    verifyDonation: async (idOrRef, options = {}) => {
      const isRef = typeof idOrRef === 'string' && idOrRef.startsWith('DON-');
      const rawAlert = typeof options === 'string' ? options : options.rawAlert;
      const amount = options.amount ? parseFloat(options.amount) : 0;
      const senderBankName = options.sender_bank_name || null;

      const condition = isRef ? 'LOWER(reference_code) = LOWER($5)' : 'id = $5::int';

      const updateSql = `
        UPDATE donations 
        SET status = 'verified', 
            verified_at = CURRENT_TIMESTAMP,
            amount = CASE WHEN $1::numeric > 0 THEN $2::numeric ELSE amount END,
            sender_bank_name = COALESCE($3, sender_bank_name),
            raw_bank_alert = COALESCE($4, raw_bank_alert)
        WHERE ${condition} AND status != 'verified'
        RETURNING *
      `;

      const res = await pool.query(updateSql, [amount, amount, senderBankName, rawAlert, idOrRef]);
      if (res.rows.length > 0) {
        return { updated: true, record: formatRow(res.rows[0]) };
      }

      // If already verified, return existing record
      const fetchSql = isRef 
        ? `SELECT * FROM donations WHERE LOWER(reference_code) = LOWER($1)`
        : `SELECT * FROM donations WHERE id = $1::int`;
      const fetchRes = await pool.query(fetchSql, [idOrRef]);
      return { updated: false, record: formatRow(fetchRes.rows[0]) };
    },

    mergeAdditionalTransfer: async (existingRef, { additionalAmount, senderBankName, rawAlert }) => {
      const amount = parseFloat(additionalAmount) || 0;
      const sql = `
        UPDATE donations
        SET amount = amount + $1::numeric,
            sender_bank_name = COALESCE($2, sender_bank_name),
            verified_at = CURRENT_TIMESTAMP,
            raw_bank_alert = COALESCE($3, raw_bank_alert)
        WHERE LOWER(reference_code) = LOWER($4)
        RETURNING *
      `;
      const res = await pool.query(sql, [amount, senderBankName, rawAlert, existingRef]);
      return { merged: true, record: formatRow(res.rows[0]), additionalAmount: amount };
    },

    findVerifiedDonor: async ({ sender_bank_name, whatsapp_number }) => {
      const sql = `SELECT * FROM donations WHERE status = 'verified' ORDER BY id ASC`;
      const res = await pool.query(sql);
      const rows = res.rows.map(formatRow);
      if (!rows || rows.length === 0) return null;

      // 1. Phone match
      if (whatsapp_number) {
        const cleanPhone = whatsapp_number.replace(/[^0-9]/g, '');
        const phoneMatch = rows.find(r => {
          if (!r.whatsapp_number) return false;
          const rPhone = r.whatsapp_number.replace(/[^0-9]/g, '');
          return rPhone === cleanPhone || (cleanPhone.length >= 10 && (rPhone.endsWith(cleanPhone) || cleanPhone.endsWith(rPhone)));
        });
        if (phoneMatch) return phoneMatch;
      }

      // 2. Name match
      if (sender_bank_name) {
        const STOP_WORDS = new Set(['session', 'id', 'bank', 'transfer', 'the', 'and', 'ltd', 'limited', 'plc', 'direct', 'from']);
        const searchWords = sender_bank_name.toLowerCase().split(/\s+/).filter(w => w.length >= 2 && !STOP_WORDS.has(w));
        const nameMatch = rows.find(r => {
          const dbName = (r.sender_bank_name || `${r.first_name || ''} ${r.last_name || ''}`).toLowerCase();
          const fn = (r.first_name || '').toLowerCase();
          const ln = (r.last_name || '').toLowerCase();

          if (fn && ln && searchWords.includes(fn) && searchWords.includes(ln)) return true;
          if (dbName && (dbName.includes(sender_bank_name.toLowerCase()) || sender_bank_name.toLowerCase().includes(dbName))) return true;

          const matchCount = searchWords.filter(w => dbName.includes(w)).length;
          return matchCount >= 2;
        });
        if (nameMatch) return nameMatch;
      }

      return null;
    },

    deleteDonationByReference: async (refCode) => {
      const res = await pool.query(`DELETE FROM donations WHERE LOWER(reference_code) = LOWER($1)`, [refCode]);
      return { changes: res.rowCount };
    },

    updateTributeDetails: async (refCode, { nickname, remark, final_words }) => {
      const sql = `
        UPDATE donations
        SET nickname = COALESCE($1, nickname),
            remark = COALESCE($2, remark),
            final_words = COALESCE($3, final_words)
        WHERE LOWER(reference_code) = LOWER($4)
        RETURNING *
      `;
      const res = await pool.query(sql, [
        nickname !== undefined && nickname !== null ? nickname.trim() : null,
        remark !== undefined && remark !== null ? remark.trim() : null,
        final_words !== undefined && final_words !== null ? final_words.trim() : null,
        refCode
      ]);
      return formatRow(res.rows[0]);
    },

    updateDonorContact: async (refCode, { whatsapp_number, first_name, last_name }) => {
      const sql = `
        UPDATE donations
        SET whatsapp_number = COALESCE($1, whatsapp_number),
            first_name = COALESCE($2, first_name),
            last_name = COALESCE($3, last_name)
        WHERE LOWER(reference_code) = LOWER($4)
        RETURNING *
      `;
      const res = await pool.query(sql, [
        whatsapp_number ? whatsapp_number.trim() : null,
        first_name ? first_name.trim() : null,
        last_name ? last_name.trim() : null,
        refCode
      ]);
      return formatRow(res.rows[0]);
    },

    createDirectVerifiedDonation: async ({ sender_bank_name, amount, remark, rawAlert }) => {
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
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, '', 'direct', 'verified', CURRENT_TIMESTAMP, $8)
        RETURNING *
      `;

      const res = await pool.query(sql, [
        referenceCode,
        firstName,
        lastName,
        cleanSender,
        nickname,
        cleanRemark,
        cleanAmount,
        rawAlert || 'Direct bank transfer without prior pledge'
      ]);

      return formatRow(res.rows[0]);
    },

    reassignDirectDonation: async (directRef, targetPendingRef) => {
      const direct = await dbService.getDonationByReference(directRef);
      const target = await dbService.getDonationByReference(targetPendingRef);
      if (!direct || !target) {
        return { success: false, reason: 'Record not found' };
      }

      const updateSql = `
        UPDATE donations
        SET status = 'verified',
            verified_at = CURRENT_TIMESTAMP,
            amount = $1,
            sender_bank_name = $2,
            raw_bank_alert = $3
        WHERE LOWER(reference_code) = LOWER($4)
        RETURNING *
      `;
      await pool.query(updateSql, [direct.amount, direct.sender_bank_name, direct.raw_bank_alert, targetPendingRef]);
      await pool.query(`DELETE FROM donations WHERE LOWER(reference_code) = LOWER($1)`, [directRef]);
      const updatedTarget = await dbService.getDonationByReference(targetPendingRef);
      return { success: true, record: updatedTarget };
    },

    rejectDonation: async (idOrRef) => {
      const isRef = typeof idOrRef === 'string' && idOrRef.startsWith('DON-');
      const condition = isRef ? 'LOWER(reference_code) = LOWER($1)' : 'id = $1::int';
      const sql = `UPDATE donations SET status = 'rejected' WHERE ${condition}`;
      const res = await pool.query(sql, [idOrRef]);
      return { changes: res.rowCount };
    },

    markDonationAsPersonal: async (refCode, reason = 'Marked as personal non-donation transfer') => {
      const sql = `
        UPDATE donations
        SET status = 'personal',
            remark = COALESCE($1, remark)
        WHERE LOWER(reference_code) = LOWER($2)
        RETURNING *
      `;
      const res = await pool.query(sql, [reason, refCode]);
      return formatRow(res.rows[0]);
    },

    restorePersonalDonation: async (refCode) => {
      const sql = `
        UPDATE donations
        SET status = 'verified'
        WHERE LOWER(reference_code) = LOWER($1)
        RETURNING *
      `;
      const res = await pool.query(sql, [refCode]);
      return formatRow(res.rows[0]);
    },

    getPublicVerifiedDonations: async () => {
      const sql = `
        SELECT 
          id, reference_code, sender_bank_name, nickname,
          remark, amount, final_words, verified_at, created_at
        FROM donations
        WHERE status = 'verified'
        ORDER BY verified_at DESC, id DESC
      `;
      const res = await pool.query(sql);
      return res.rows.map(formatRow);
    },

    getSummaryStats: async () => {
      const sql = `
        SELECT 
          COUNT(CASE WHEN status = 'verified' THEN 1 END)::int as verified_count,
          COALESCE(SUM(CASE WHEN status = 'verified' THEN amount END), 0)::float as total_amount,
          COUNT(CASE WHEN status = 'pending' THEN 1 END)::int as pending_count
        FROM donations
      `;
      const res = await pool.query(sql);
      const row = res.rows[0];
      return {
        verified_count: parseInt(row?.verified_count || 0, 10),
        total_amount: parseFloat(row?.total_amount || 0),
        pending_count: parseInt(row?.pending_count || 0, 10)
      };
    },

    getAllDonations: async (limit = 100) => {
      const sql = `SELECT * FROM donations ORDER BY id DESC LIMIT $1`;
      const res = await pool.query(sql, [limit]);
      return res.rows.map(formatRow);
    },

    getAdminOverview: async () => {
      const statsSql = `
        SELECT 
          COUNT(CASE WHEN status = 'verified' THEN 1 END)::int as verified_count,
          COALESCE(SUM(CASE WHEN status = 'verified' THEN amount END), 0)::float as total_amount,
          COUNT(CASE WHEN status = 'pending' THEN 1 END)::int as pending_count,
          COUNT(CASE WHEN status = 'verified' AND (preferred_channel = 'direct' OR whatsapp_number IS NULL OR whatsapp_number = '') THEN 1 END)::int as unlinked_count,
          COUNT(CASE WHEN status = 'personal' THEN 1 END)::int as personal_count
        FROM donations
      `;
      const [statsRes, pendingRes, unlinkedRes, verifiedRes, personalRes] = await Promise.all([
        pool.query(statsSql),
        pool.query(`SELECT * FROM donations WHERE status = 'pending' ORDER BY id DESC LIMIT 150`),
        pool.query(`SELECT * FROM donations WHERE status = 'verified' AND (preferred_channel = 'direct' OR whatsapp_number IS NULL OR whatsapp_number = '') ORDER BY id DESC LIMIT 150`),
        pool.query(`SELECT * FROM donations WHERE status = 'verified' ORDER BY verified_at DESC, id DESC LIMIT 200`),
        pool.query(`SELECT * FROM donations WHERE status = 'personal' ORDER BY id DESC LIMIT 150`)
      ]);

      return {
        stats: {
          verified_count: parseInt(statsRes.rows[0]?.verified_count || 0, 10),
          total_amount: parseFloat(statsRes.rows[0]?.total_amount || 0),
          pending_count: parseInt(statsRes.rows[0]?.pending_count || 0, 10),
          unlinked_count: parseInt(statsRes.rows[0]?.unlinked_count || 0, 10),
          personal_count: parseInt(statsRes.rows[0]?.personal_count || 0, 10)
        },
        pending: pendingRes.rows.map(formatRow),
        unlinked: unlinkedRes.rows.map(formatRow),
        verified: verifiedRes.rows.map(formatRow),
        personal: personalRes.rows.map(formatRow)
      };
    },

    isEmailProcessed: async (messageId) => {
      if (!messageId) return false;
      const res = await pool.query('SELECT 1 FROM processed_emails WHERE message_id = $1', [messageId]);
      return res.rows.length > 0;
    },

    markEmailProcessed: async (messageId) => {
      if (!messageId) return false;
      await pool.query('INSERT INTO processed_emails (message_id) VALUES ($1) ON CONFLICT (message_id) DO NOTHING', [messageId]);
      return true;
    },

    addSystemLog: async (service, level, message) => {
      try {
        const sql = `INSERT INTO system_logs (service, level, message) VALUES ($1, $2, $3) RETURNING *`;
        const res = await pool.query(sql, [service || 'system', level || 'info', message || '']);
        return res.rows[0];
      } catch (err) {
        console.error('[DB:Log] Failed to persist system log:', err.message);
        return null;
      }
    },

    getSystemLogs: async ({ service, level, search, limit = 100, offset = 0 } = {}) => {
      const conditions = [];
      const params = [];
      let idx = 1;

      if (service) {
        conditions.push(`service = $${idx++}`);
        params.push(service);
      }
      if (level) {
        conditions.push(`level = $${idx++}`);
        params.push(level);
      }
      if (search) {
        conditions.push(`message ILIKE $${idx++}`);
        params.push(`%${search}%`);
      }

      const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
      const countSql = `SELECT COUNT(*) FROM system_logs ${whereClause}`;
      const dataSql = `SELECT * FROM system_logs ${whereClause} ORDER BY id DESC LIMIT $${idx++} OFFSET $${idx++}`;

      const [countRes, dataRes] = await Promise.all([
        pool.query(countSql, params),
        pool.query(dataSql, [...params, limit, offset])
      ]);

      return {
        total: parseInt(countRes.rows[0].count, 10),
        logs: dataRes.rows
      };
    }
  };

} else {
  // ==========================================
  // SQLITE IMPLEMENTATION (OFFLINE FALLBACK / LOCAL)
  // ==========================================
  const sqlite3 = require('sqlite3').verbose();
  const dbPath = path.resolve(config.dataDir, 'database.sqlite');
  
  db = new sqlite3.Database(dbPath, (err) => {
    if (err) {
      console.error('❌ Failed to connect to SQLite database:', err.message);
    } else {
      console.log('✅ Connected to local SQLite database:', dbPath);
    }
  });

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

    db.run(`
      CREATE TABLE IF NOT EXISTS processed_emails (
        message_id TEXT PRIMARY KEY,
        processed_at DATETIME DEFAULT CURRENT_TIMESTAMP
      )
    `);

    db.run(`
      CREATE TABLE IF NOT EXISTS baileys_auth (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
      )
    `);

    db.run(`
      CREATE TABLE IF NOT EXISTS system_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        service TEXT NOT NULL,
        level TEXT DEFAULT 'info',
        message TEXT NOT NULL,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP
      )
    `);

    db.run(`CREATE INDEX IF NOT EXISTS idx_donations_ref ON donations(reference_code)`);
    db.run(`CREATE INDEX IF NOT EXISTS idx_donations_status ON donations(status)`);
    db.run(`CREATE INDEX IF NOT EXISTS idx_logs_service ON system_logs(service)`);
    db.run(`CREATE INDEX IF NOT EXISTS idx_logs_id_desc ON system_logs(id DESC)`);
  });

  authStorage = {
    get: (key) => {
      return new Promise((resolve) => {
        db.get('SELECT value FROM baileys_auth WHERE key = ?', [key], (err, row) => {
          if (err) return resolve(null);
          resolve(row?.value || null);
        });
      });
    },
    set: (key, value) => {
      return new Promise((resolve) => {
        db.run(`
          INSERT INTO baileys_auth (key, value, updated_at)
          VALUES (?, ?, CURRENT_TIMESTAMP)
          ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP
        `, [key, value], (err) => {
          resolve(!err);
        });
      });
    },
    remove: (key) => {
      return new Promise((resolve) => {
        db.run('DELETE FROM baileys_auth WHERE key = ?', [key], (err) => {
          resolve(!err);
        });
      });
    }
  };

  dbService = {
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
          resolve(formatRow({
            id: this.lastID,
            reference_code: referenceCode,
            ...data,
            sender_bank_name: fullName,
            nickname
          }));
        });
      });
    },

    getDonationByReference: (referenceCode) => {
      return new Promise((resolve, reject) => {
        const sql = `SELECT * FROM donations WHERE reference_code = ? COLLATE NOCASE`;
        db.get(sql, [referenceCode], (err, row) => {
          if (err) return reject(err);
          resolve(formatRow(row));
        });
      });
    },

    getDonationById: (id) => {
      return new Promise((resolve, reject) => {
        const sql = `SELECT * FROM donations WHERE id = ?`;
        db.get(sql, [id], (err, row) => {
          if (err) return reject(err);
          resolve(formatRow(row));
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
            return resolve({ updated: true, record: formatRow(row) });
          });
        });
      });
    },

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
            resolve({ merged: true, record: formatRow(row), additionalAmount: amount });
          }).catch(reject);
        });
      });
    },

    findVerifiedDonor: ({ sender_bank_name, whatsapp_number }) => {
      return new Promise((resolve, reject) => {
        const sql = `SELECT * FROM donations WHERE status = 'verified' ORDER BY id ASC`;
        db.all(sql, [], (err, rows) => {
          if (err) return reject(err);
          if (!rows || rows.length === 0) return resolve(null);

          const formattedRows = rows.map(formatRow);

          // 1. Phone match
          if (whatsapp_number) {
            const cleanPhone = whatsapp_number.replace(/[^0-9]/g, '');
            const phoneMatch = formattedRows.find(r => {
              if (!r.whatsapp_number) return false;
              const rPhone = r.whatsapp_number.replace(/[^0-9]/g, '');
              return rPhone === cleanPhone || (cleanPhone.length >= 10 && (rPhone.endsWith(cleanPhone) || cleanPhone.endsWith(rPhone)));
            });
            if (phoneMatch) return resolve(phoneMatch);
          }

          // 2. Name match
          if (sender_bank_name) {
            const STOP_WORDS = new Set(['session', 'id', 'bank', 'transfer', 'the', 'and', 'ltd', 'limited', 'plc', 'direct', 'from']);
            const searchWords = sender_bank_name.toLowerCase().split(/\s+/).filter(w => w.length >= 2 && !STOP_WORDS.has(w));
            const nameMatch = formattedRows.find(r => {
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

    updateDonorContact: (refCode, { whatsapp_number, first_name, last_name }) => {
      return new Promise((resolve, reject) => {
        const sql = `
          UPDATE donations
          SET whatsapp_number = COALESCE(?, whatsapp_number),
              first_name = COALESCE(?, first_name),
              last_name = COALESCE(?, last_name)
          WHERE reference_code = ? COLLATE NOCASE
        `;
        db.run(sql, [
          whatsapp_number ? whatsapp_number.trim() : null,
          first_name ? first_name.trim() : null,
          last_name ? last_name.trim() : null,
          refCode
        ], function(err) {
          if (err) return reject(err);
          dbService.getDonationByReference(refCode).then(resolve).catch(reject);
        });
      });
    },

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

    markDonationAsPersonal: (refCode, reason = 'Marked as personal non-donation transfer') => {
      return new Promise((resolve, reject) => {
        const sql = `UPDATE donations SET status = 'personal', remark = COALESCE(?, remark) WHERE LOWER(reference_code) = LOWER(?)`;
        db.run(sql, [reason, refCode], function (err) {
          if (err) return reject(err);
          dbService.getDonationByReference(refCode).then(resolve).catch(reject);
        });
      });
    },

    restorePersonalDonation: (refCode) => {
      return new Promise((resolve, reject) => {
        const sql = `UPDATE donations SET status = 'verified' WHERE LOWER(reference_code) = LOWER(?)`;
        db.run(sql, [refCode], function (err) {
          if (err) return reject(err);
          dbService.getDonationByReference(refCode).then(resolve).catch(reject);
        });
      });
    },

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
          resolve((rows || []).map(formatRow));
        });
      });
    },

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
          resolve({
            verified_count: parseInt(row?.verified_count || 0, 10),
            total_amount: parseFloat(row?.total_amount || 0),
            pending_count: parseInt(row?.pending_count || 0, 10)
          });
        });
      });
    },

    getAllDonations: (limit = 100) => {
      return new Promise((resolve, reject) => {
        const sql = `SELECT * FROM donations ORDER BY id DESC LIMIT ?`;
        db.all(sql, [limit], (err, rows) => {
          if (err) return reject(err);
          resolve((rows || []).map(formatRow));
        });
      });
    },

    getAdminOverview: () => {
      return new Promise((resolve, reject) => {
        const statsSql = `
          SELECT 
            COUNT(CASE WHEN status = 'verified' THEN 1 END) as verified_count,
            COALESCE(SUM(CASE WHEN status = 'verified' THEN amount END), 0) as total_amount,
            COUNT(CASE WHEN status = 'pending' THEN 1 END) as pending_count,
            COUNT(CASE WHEN status = 'verified' AND (preferred_channel = 'direct' OR whatsapp_number IS NULL OR whatsapp_number = '') THEN 1 END) as unlinked_count,
            COUNT(CASE WHEN status = 'personal' THEN 1 END) as personal_count
          FROM donations
        `;
        db.get(statsSql, [], (err, statsRow) => {
          if (err) return reject(err);
          db.all(`SELECT * FROM donations WHERE status = 'pending' ORDER BY id DESC LIMIT 150`, [], (pErr, pRows) => {
            if (pErr) return reject(pErr);
            db.all(`SELECT * FROM donations WHERE status = 'verified' AND (preferred_channel = 'direct' OR whatsapp_number IS NULL OR whatsapp_number = '') ORDER BY id DESC LIMIT 150`, [], (uErr, uRows) => {
              if (uErr) return reject(uErr);
              db.all(`SELECT * FROM donations WHERE status = 'verified' ORDER BY verified_at DESC, id DESC LIMIT 200`, [], (vErr, vRows) => {
                if (vErr) return reject(vErr);
                db.all(`SELECT * FROM donations WHERE status = 'personal' ORDER BY id DESC LIMIT 150`, [], (persErr, persRows) => {
                  if (persErr) return reject(persErr);
                  resolve({
                    stats: {
                      verified_count: parseInt(statsRow?.verified_count || 0, 10),
                      total_amount: parseFloat(statsRow?.total_amount || 0),
                      pending_count: parseInt(statsRow?.pending_count || 0, 10),
                      unlinked_count: parseInt(statsRow?.unlinked_count || 0, 10),
                      personal_count: parseInt(statsRow?.personal_count || 0, 10)
                    },
                    pending: (pRows || []).map(formatRow),
                    unlinked: (uRows || []).map(formatRow),
                    verified: (vRows || []).map(formatRow),
                    personal: (persRows || []).map(formatRow)
                  });
                });
              });
            });
          });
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
    },

    addSystemLog: (service, level, message) => {
      return new Promise((resolve) => {
        const sql = `INSERT INTO system_logs (service, level, message) VALUES (?, ?, ?)`;
        db.run(sql, [service || 'system', level || 'info', message || ''], function (err) {
          if (err) return resolve(null);
          resolve({ id: this.lastID, service, level, message, created_at: new Date().toISOString() });
        });
      });
    },

    getSystemLogs: ({ service, level, search, limit = 100, offset = 0 } = {}) => {
      return new Promise((resolve, reject) => {
        const conditions = [];
        const params = [];

        if (service) {
          conditions.push(`service = ?`);
          params.push(service);
        }
        if (level) {
          conditions.push(`level = ?`);
          params.push(level);
        }
        if (search) {
          conditions.push(`message LIKE ?`);
          params.push(`%${search}%`);
        }

        const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
        const countSql = `SELECT COUNT(*) as count FROM system_logs ${whereClause}`;
        const dataSql = `SELECT * FROM system_logs ${whereClause} ORDER BY id DESC LIMIT ? OFFSET ?`;

        db.get(countSql, params, (err, countRow) => {
          if (err) return reject(err);
          db.all(dataSql, [...params, limit, offset], (dataErr, rows) => {
            if (dataErr) return reject(dataErr);
            resolve({
              total: countRow?.count || 0,
              logs: rows || []
            });
          });
        });
      });
    }
  };
}

module.exports = {
  db,
  pool,
  isPostgres,
  authStorage,
  dbService
};

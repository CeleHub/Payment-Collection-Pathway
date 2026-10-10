const { pool, db, isPostgres } = require('../db');

/**
 * Script to clean all donation records and processed email history
 * while PRESERVING the WhatsApp login session in baileys_auth.
 * 
 * Run with: npm run db:reset
 */
async function resetDatabase() {
  console.log('🧹 Clearing test donation records and email history...');

  try {
    if (isPostgres && pool) {
      await pool.query('TRUNCATE TABLE donations RESTART IDENTITY');
      await pool.query('TRUNCATE TABLE processed_emails');
      console.log('✅ [Neon PostgreSQL] Donations and email history cleared successfully!');
      console.log('🔒 WhatsApp login session was preserved (no need to rescan QR code).');
      process.exit(0);
    } else if (db) {
      await new Promise((resolve, reject) => {
        db.serialize(() => {
          db.run('DELETE FROM donations');
          db.run('DELETE FROM processed_emails', (err) => {
            if (err) return reject(err);
            resolve();
          });
        });
      });
      console.log('✅ [SQLite] Local donations and email history cleared successfully!');
      process.exit(0);
    } else {
      console.log('⚠️ No active database connection found.');
      process.exit(1);
    }
  } catch (err) {
    console.error('❌ Failed to clear database:', err.message);
    process.exit(1);
  }
}

resetDatabase();


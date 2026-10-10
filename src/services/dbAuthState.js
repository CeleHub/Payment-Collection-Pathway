const { proto, initAuthCreds, BufferJSON } = require('@whiskeysockets/baileys');

/**
 * Custom authentication state for Baileys that persists session keys
 * in a database (Neon PostgreSQL or SQLite) instead of an ephemeral local filesystem.
 * 
 * Ensures that Render redeployments or container restarts do not log out WhatsApp.
 */
async function useDbAuthState(authStorage) {
  const credsData = await authStorage.get('creds');
  const creds = credsData ? JSON.parse(credsData, BufferJSON.reviver) : initAuthCreds();

  return {
    state: {
      creds,
      keys: {
        get: async (type, ids) => {
          const data = {};
          await Promise.all(
            ids.map(async (id) => {
              const raw = await authStorage.get(`${type}-${id}`);
              if (raw) {
                let value = JSON.parse(raw, BufferJSON.reviver);
                if (type === 'app-state-sync-key' && value) {
                  value = proto.Message.AppStateSyncKeyData.fromObject(value);
                }
                data[id] = value;
              }
            })
          );
          return data;
        },
        set: async (dataset) => {
          const tasks = [];
          for (const category in dataset) {
            for (const id in dataset[category]) {
              const value = dataset[category][id];
              const key = `${category}-${id}`;
              if (value) {
                const serialized = JSON.stringify(value, BufferJSON.replacer);
                tasks.push(authStorage.set(key, serialized));
              } else {
                tasks.push(authStorage.remove(key));
              }
            }
          }
          await Promise.all(tasks);
        }
      }
    },
    saveCreds: async () => {
      const serialized = JSON.stringify(creds, BufferJSON.replacer);
      await authStorage.set('creds', serialized);
    }
  };
}

module.exports = { useDbAuthState };


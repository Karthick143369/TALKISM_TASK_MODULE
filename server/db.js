import { MongoClient } from 'mongodb'

export async function connect() {
  if (!process.env.MONGODB_URI) throw new Error('Set MONGODB_URI in .env')
  const client = new MongoClient(process.env.MONGODB_URI, { maxPoolSize: 20, serverSelectionTimeoutMS: 8000 })
  try {
    await client.connect()
    const db = client.db(process.env.MONGODB_DB || 'talkisam')
    const collections = Object.fromEntries(['users', 'tasks', 'sessions'].map(name => [name, db.collection(name)]))
    const { users, tasks, sessions } = collections
    await Promise.all([
      users.createIndex({ email: 1 }, { unique: true }),
      users.createIndex({ googleSub: 1 }, { unique: true, sparse: true }),
      users.createIndex({ role: 1, _id: -1 }),
      tasks.createIndex({ assigneeId: 1, _id: -1 }),
      sessions.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
    ])
    return { ...collections, client }
  } catch (error) {
    await client.close()
    throw error
  }
}

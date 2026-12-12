import "dotenv/config"
import { z } from 'zod'
import { connect } from './db.js'
import { email, name, password, hashPassword } from './security.js'

const admin = z.object({ name, email, password }).parse({
  name: process.env.ADMIN_NAME || 'Workspace Admin',
  email: process.env.ADMIN_EMAIL,
  password: process.env.ADMIN_PASSWORD,
})
const { client, users } = await connect()
try {
  const { insertedId } = await users.insertOne({
    name: admin.name, email: admin.email, passwordHash: await hashPassword(admin.password),
    role: 'admin', createdAt: new Date(),
  })
  console.log('Admin created:', insertedId.toString())
} catch (error) {
  if (error.code !== 11000) throw error
  console.error('That email already exists. No account was changed.')
  process.exitCode = 1
} finally {
  await client.close()
}

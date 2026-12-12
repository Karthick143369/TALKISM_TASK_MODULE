import express from 'express'
import helmet from 'helmet'
import { parseCookie } from 'cookie'
import { rateLimit } from 'express-rate-limit'
import { ObjectId } from 'mongodb'
import { z } from 'zod'
import { digest, email, hashPassword, name, newToken, password, profile, verifyPassword } from './security.js'
import { registerGoogle } from './google.js'
import { registerReports } from './reports.js'

const id = z.string().regex(/^[a-f\d]{24}$/i).transform(value => new ObjectId(value))
const taskStatus = z.enum(['open', 'in_progress', 'done'])
const taskDetails = z.object({
  title: z.string().trim().min(2).max(120),
  description: z.string().trim().max(2000),
  dueDate: z.iso.date().nullable(),
})
const cookieName = 'talkisam_session'
const sessionAge = 8 * 60 * 60 * 1000
const cookieOptions = { httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production', path: '/' }
const dummyHash = '0'.repeat(32) + ':' + '0'.repeat(128)

async function page(collection, filter, cursor, projection) {
  const before = cursor === undefined ? {} : { _id: { $lt: id.parse(cursor) } }
  const rows = await collection.find({ ...filter, ...before }, { projection }).sort({ _id: -1 }).limit(26).toArray()
  const items = rows.slice(0, 25)
  return { items, nextCursor: rows.length > 25 ? items.at(-1)._id.toString() : null }
}

export function createApp({ users, tasks, sessions }, staticDir) {
  const app = express()
  if (process.env.TRUST_PROXY_HOPS) app.set('trust proxy', Number(process.env.TRUST_PROXY_HOPS))
  app.disable('x-powered-by')
  app.use(helmet({ strictTransportSecurity: cookieOptions.secure ? undefined : false,
    contentSecurityPolicy: { directives: { upgradeInsecureRequests: cookieOptions.secure ? [] : null } } }))
  app.get('/healthz', (req, res) => res.set('Cache-Control', 'no-store').json({ status: 'ok' }))
  const api = express.Router()
  app.use('/api', api)
  api.use((req, res, next) => {
    res.set('Cache-Control', 'no-store')
    if (['GET', 'HEAD'].includes(req.method)) return next()
    // A custom header blocks cross-origin browser writes because the API never grants CORS.
    if (req.get('X-Talkisam-Request') !== '1') return res.status(403).json({ error: 'Request rejected.' })
    next()
  })
  api.use(express.json({ limit: '16kb' }))

  async function signIn(req, res, userId) {
    const previous = parseCookie(req.headers.cookie ?? '')[cookieName]
    if (previous) await sessions.deleteOne({ _id: digest(previous) })
    const token = newToken()
    await sessions.insertOne({ _id: digest(token), userId, expiresAt: new Date(Date.now() + sessionAge) })
    res.cookie(cookieName, token, { ...cookieOptions, maxAge: sessionAge })
  }

  registerGoogle(api, { users, cookieOptions, signIn })

  api.post('/auth/login', rateLimit({ windowMs: 15 * 60_000, limit: 20, skipSuccessfulRequests: true,
    message: { error: 'Too many sign-in attempts. Try again in 15 minutes.' } }), async (req, res) => {
    const input = z.object({ email, password: z.string().min(1).max(128), role: z.enum(['admin', 'user']) }).parse(req.body)
    const user = await users.findOne({ email: input.email, role: input.role }, { projection: { ...profile, passwordHash: 1 } })
    const valid = await verifyPassword(input.password, user?.passwordHash ?? dummyHash)
    if (!user || !valid) return res.status(401).json({ error: 'Email or password is incorrect.' })
    await signIn(req, res, user._id)
    const { passwordHash, ...account } = user
    res.json(account)
  })

  api.post('/auth/logout', async (req, res) => {
    const value = parseCookie(req.headers.cookie ?? '')[cookieName]
    if (value) await sessions.deleteOne({ _id: digest(value) })
    res.clearCookie(cookieName, cookieOptions).sendStatus(204)
  })

  api.use(async (req, res, next) => {
    const value = parseCookie(req.headers.cookie ?? '')[cookieName]
    const session = value && await sessions.findOne({ _id: digest(value), expiresAt: { $gt: new Date() } })
    const account = session && await users.findOne({ _id: session.userId }, { projection: profile })
    if (!account) return res.status(401).json({ error: 'Please sign in.' })
    req.account = account
    next()
  })
  api.get('/auth/me', (req, res) => res.json(req.account))

  const admin = express.Router()
  api.use('/admin', admin)
  admin.use((req, res, next) => {
    if (req.account.role !== 'admin') return res.status(403).json({ error: 'Administrator access required.' })
    next()
  })
  registerReports(admin, { users, tasks, id })
  admin.get('/users', async (req, res) => res.json(await page(users, { role: 'user' }, req.query.cursor, profile)))
  admin.post('/users', async (req, res) => {
    const input = z.object({ name, email, password }).parse(req.body)
    const account = { name: input.name, email: input.email, role: 'user' }
    const { insertedId } = await users.insertOne({ ...account, passwordHash: await hashPassword(input.password), createdAt: new Date() })
    res.status(201).json({ ...account, _id: insertedId })
  })
  admin.get('/users/:id/tasks', async (req, res) => {
    res.json(await page(tasks, { assigneeId: id.parse(req.params.id) }, req.query.cursor))
  })
  admin.post('/tasks', async (req, res) => {
    const input = taskDetails.extend({
      assigneeId: id,
      description: taskDetails.shape.description.default(''),
      dueDate: taskDetails.shape.dueDate.default(null),
    }).parse(req.body)
    const assignee = await users.findOne({ _id: input.assigneeId, role: 'user' }, { projection: { _id: 1 } })
    if (!assignee) return res.status(404).json({ error: 'User not found.' })
    const task = { ...input, status: 'open', createdAt: new Date(), createdBy: req.account._id }
    const { insertedId } = await tasks.insertOne(task)
    res.status(201).json({ ...task, _id: insertedId })
  })
  admin.patch('/tasks/:id', async (req, res) => {
    const changes = taskDetails.extend({ status: taskStatus }).partial().strict().parse(req.body)
    if (Object.keys(changes).length === 0) return res.status(400).json({ error: 'Provide at least one task field to update.' })
    const result = await tasks.updateOne({ _id: id.parse(req.params.id) },
      { $set: { ...changes, updatedAt: new Date() } })
    if (!result.matchedCount) return res.status(404).json({ error: 'Task not found.' })
    res.sendStatus(204)
  })
  admin.delete('/tasks/:id', async (req, res) => {
    const result = await tasks.deleteOne({ _id: id.parse(req.params.id) })
    if (!result.deletedCount) return res.status(404).json({ error: 'Task not found.' })
    res.sendStatus(204)
  })

  api.get('/tasks', async (req, res) => {
    res.json(await page(tasks, { assigneeId: req.account._id }, req.query.cursor))
  })
  api.patch('/tasks/:id', async (req, res) => {
    const { status } = z.object({ status: taskStatus }).parse(req.body)
    const result = await tasks.updateOne({ _id: id.parse(req.params.id), assigneeId: req.account._id },
      { $set: { status, updatedAt: new Date() } })
    if (!result.matchedCount) return res.status(404).json({ error: 'Task not found.' })
    res.sendStatus(204)
  })
  api.use((req, res) => res.status(404).json({ error: 'Endpoint not found.' }))
  if (staticDir) {
    app.use(express.static(staticDir))
    app.get(['/login/admin', '/login/user'], (req, res) => res.sendFile('index.html', { root: staticDir }))
  }
  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error)
    if (error instanceof z.ZodError) return res.status(400).json({ error: error.issues[0].message })
    if (error.code === 11000) return res.status(409).json({ error: 'That email is already in use.' })
    if (error.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid JSON.' })
    if (error.type === 'entity.too.large') return res.status(413).json({ error: 'Request is too large.' })
    console.error('Request failed:', error.name, error.code ?? '')
    res.status(500).json({ error: 'Something went wrong. Try again.' })
  })
  return app
}

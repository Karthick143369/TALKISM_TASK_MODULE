import ExcelJS from 'exceljs'
import { z } from 'zod'
import { email } from './security.js'

const labels = { open: 'Open', in_progress: 'In progress', done: 'Done' }
const columns = [
  { header: 'Team member', key: 'name', width: 26 },
  { header: 'Email', key: 'email', width: 34 },
  { header: 'Total tasks', key: 'total', width: 14 },
  { header: 'Open', key: 'open', width: 12 },
  { header: 'In progress', key: 'in_progress', width: 14 },
  { header: 'Done', key: 'done', width: 12 },
  { header: 'Overdue', key: 'overdue', width: 12 },
]

function taskPipeline(filter = {}, limit, status) {
  const today = new Date().toISOString().slice(0, 10)
  const count = condition => ({ $sum: { $cond: [condition, 1, 0] } })
  return [
    { $match: { role: 'user', ...filter } },
    { $sort: { _id: -1 } },
    ...(limit && !status ? [{ $limit: limit }] : []),
    { $lookup: {
      from: 'tasks', localField: '_id', foreignField: 'assigneeId', as: 'counts',
      pipeline: [{ $group: {
        _id: null,
        total: { $sum: 1 },
        open: count({ $eq: ['$status', 'open'] }),
        in_progress: count({ $eq: ['$status', 'in_progress'] }),
        done: count({ $eq: ['$status', 'done'] }),
        overdue: count({ $and: [{ $ne: ['$status', 'done'] }, { $gt: ['$dueDate', ''] }, { $lt: ['$dueDate', today] }] }),
      } }],
    } },
    { $project: {
      name: 1, email: 1,
      ...Object.fromEntries(columns.slice(2).map(({ key }) => [key, { $ifNull: [{ $first: '$counts.' + key }, 0] }])),
    } },
    ...(status ? [{ $match: { [status]: { $gt: 0 } } }, { $limit: limit }] : []),
  ]
}

export function registerReports(admin, { users, tasks, id }) {
  admin.get('/reports', async (req, res) => {
    const { cursor, search, status } = z.object({
      cursor: id.optional(),
      search: z.string().trim().max(100).optional(),
      status: z.enum(['open', 'in_progress', 'done', 'overdue']).optional(),
    }).parse(req.query)
    const filter = cursor ? { _id: { $lt: cursor } } : {}
    if (search) {
      const literal = new RegExp(search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i')
      filter.$or = [{ name: literal }, { email: literal }]
    }
    const size = 10
    const rows = await users.aggregate(taskPipeline(filter, size + 1, status)).toArray()
    const items = rows.slice(0, size)
    res.json({ items, nextCursor: rows.length > size ? items.at(-1)._id.toString() : null })
  })

  admin.get('/reports/overview', async (req, res) => {
    const keys = columns.slice(2).map(({ key }) => key)
    const [counts] = await users.aggregate([
      ...taskPipeline(),
      { $group: { _id: null, ...Object.fromEntries(keys.map(key => [key, { $sum: '$' + key }])) } },
      { $project: { _id: 0 } },
    ]).toArray()
    res.json(counts ?? Object.fromEntries(keys.map(key => [key, 0])))
  })

  admin.post('/reports/chat', async (req, res) => {
    const input = z.object({ email, question: z.enum(['summary', 'overdue', 'done']) }).parse(req.body)
    const cursor = users.aggregate(taskPipeline({ email: input.email }, 1))
    const row = await cursor.next().finally(() => cursor.close())
    if (!row) return res.status(404).json({ error: 'No team member has that email address.' })
    const replies = {
      summary: `${row.name} has ${row.total} tasks. Open: ${row.open}. In progress: ${row.in_progress}. Done: ${row.done}. Overdue: ${row.overdue}.`,
      overdue: `${row.name} has ${row.overdue} overdue tasks out of ${row.open + row.in_progress} unfinished tasks.`,
      done: `${row.name} has completed ${row.done} of ${row.total} tasks.`,
    }
    res.json({ answer: replies[input.question] })
  })

  admin.get('/reports.xlsx', async (req, res, next) => {
    const counts = users.aggregate(taskPipeline())
    const details = tasks.aggregate([
      { $lookup: {
        from: 'users', localField: 'assigneeId', foreignField: '_id', as: 'member',
        pipeline: [{ $match: { role: 'user' } }, { $project: { name: 1, email: 1 } }],
      } },
      { $unwind: '$member' },
      { $project: { member: 1, title: 1, description: 1, status: 1, dueDate: 1 } },
    ])
    const abort = () => {
      if (!res.writableFinished) void Promise.allSettled([counts.close(), details.close()])
    }
    res.once('close', abort)
    try {
      res.attachment('talkisam-task-report.xlsx')
      const workbook = new ExcelJS.stream.xlsx.WorkbookWriter({ stream: res, useStyles: true })
      const summary = workbook.addWorksheet('User summary')
      summary.columns = columns
      summary.getRow(1).font = { bold: true }
      for await (const row of counts) summary.addRow(row).commit()
      summary.commit()

      const sheet = workbook.addWorksheet('Tasks')
      sheet.columns = [
        ...columns.slice(0, 2),
        { header: 'Task', key: 'title', width: 42 },
        { header: 'Description', key: 'description', width: 55 },
        { header: 'Status', key: 'status', width: 16 },
        { header: 'Due date', key: 'dueDate', width: 16 },
      ]
      sheet.getRow(1).font = { bold: true }
      for await (const task of details) {
        sheet.addRow({ ...task, ...task.member, status: labels[task.status] ?? task.status }).commit()
      }
      sheet.commit()
      await workbook.commit()
    } catch (error) {
      if (!res.destroyed) {
        if (!res.headersSent) res.removeHeader('Content-Disposition')
        next(error)
      }
    } finally {
      res.off('close', abort)
      await Promise.allSettled([counts.close(), details.close()])
    }
  })
}

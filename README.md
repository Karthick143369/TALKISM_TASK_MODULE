# TALKISAM USER MANAGEMENT SYSTEM

A MERN application for creating team accounts, assigning tasks, and tracking their status.

| Role | Available actions |
| --- | --- |
| Administrator | Create user accounts, assign tasks, view each user's assignments, edit task details and status, and delete tasks |
| Team member | View their own assignments and update their status to Open, In progress, or Done |

## Run locally

Requires Node.js 22.12 or later and a MongoDB server. From this project's directory:

1. Run `npm ci`.
2. Copy `.env.example` to `.env`. Set `ADMIN_EMAIL` and a unique `ADMIN_PASSWORD` with 8–64 characters. Set `MONGODB_URI` to your MongoDB connection string if you use MongoDB Atlas or an existing instance. Keep the connection string and password private.
3. For the included local MongoDB instance, run `docker compose up -d`. Skip this command if you already have a MongoDB instance. The Docker configuration is for local development and binds MongoDB to `127.0.0.1:27018`. If upgrading an existing local checkout, update its `MONGODB_URI` to `mongodb://127.0.0.1:27018` and keep your existing admin settings.
4. Run `npm run seed:admin` once to create your administrator account. You can remove `ADMIN_PASSWORD` from `.env` after seeding.
5. Start the API with `npm run api` and the React development server with `npm run dev` in separate terminals. Open the URL Vite prints, normally `http://localhost:5173`. Vite proxies API requests to port 4000, so keep that port in development.
6. Sign in as the administrator, click **Create user**, then select the user and click **Assign task**. Provide the initial credentials to the team member privately.

## Run the production build

Run `npm run build` followed by `npm start`. Express serves both the built frontend and API on port 4000 by default. For deployment, set `NODE_ENV=production`, use HTTPS, and connect to an authenticated MongoDB instance. If deployed behind a reverse proxy, configure `TRUST_PROXY_HOPS` to the exact number of trusted hops and keep the origin private.

## Implementation

- The browser restores login state via `GET /api/auth/me`. An HTTP-only cookie holds an opaque session token. MongoDB stores its SHA-256 digest and expiry. Signing out revokes that session.
- Express checks the account's database role before handling admin requests. Every team member task read or update is scoped to the authenticated account.
- Passwords use salted scrypt hashes. The login endpoint limits failed attempts per IP per API process. Browser writes require a same-origin custom header, and the API grants no cross-origin access.
- MongoDB uses a shared connection pool, unique email indexing, indexed cursor pagination in batches of 25, and a TTL index for expired sessions. The API checks expiry on each authenticated request.

## Set up Google sign-in

1. In Google Cloud, configure the OAuth consent screen and create an OAuth client of type **Web application**. Add `http://localhost:5173/api/auth/google/callback` as an authorized redirect URI for development. If the app is in testing mode, add the Google accounts you want to test as test users.
2. Set `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, and `GOOGLE_REDIRECT_URI` in the root `.env`, then restart the API. Keep the client secret on the server. In production, register the public HTTPS callback URL and set `GOOGLE_REDIRECT_URI` to the same value.
3. As an administrator, create a team-member account using the person's Gmail or Google Workspace email. That person can choose **Continue with Google** on the team-member panel. The first sign-in links the existing team member to that Google identity. Team members sign in at `/login/user`. Administrators sign in with a password at `/login/admin`. The main sign-in page links to the administrator page.

## Reports and chat

Open **Reports & chat** from the admin dashboard. The report lists all team members, including people with zero assignments. **Download XLSX** exports the full report as a workbook with **User summary** and **Tasks** sheets. Overdue counts include unfinished tasks with due dates before the current UTC date.

The status chat uses three predefined questions and reads current counts from MongoDB. Select a team member in the report to fill their email, or enter it yourself.

## Deploy to Render with MongoDB Atlas

The included `render.yaml` deploys one HTTPS web service. Express serves the React build and API from the same origin. The free Singapore instance is for demos and can sleep when idle.

1. Push the project to a Git repository with `render.yaml` and `package.json` at the repository root. Keep `.env`, `.env.atlas`, and other secret files out of Git.
2. Create a MongoDB Atlas cluster and a database user with read and write access to the `talkisam` database. Copy its driver connection string.
3. In Render, choose **New → Blueprint**, select the repository, and enter the Atlas connection string as `MONGODB_URI` when prompted.
4. In the Render service, open **Connect → Outbound**. Add those IP ranges to the Atlas IP access list. If the first deploy failed while you set up the allowlist, redeploy after adding the ranges.
5. For a fresh Atlas database, temporarily allow your Mac’s public IP in Atlas. In your local project, create a private `.env.atlas` file with `MONGODB_URI`, `MONGODB_DB=talkisam`, `ADMIN_EMAIL`, and `ADMIN_PASSWORD` (8–64 characters). From the project root, install dependencies and run the seed using a supported Node runtime:

   ```bash
   npm exec --yes --package=node@24.24.0 --call 'npm ci'
   npm exec --yes --package=node@24.24.0 --call 'DOTENV_CONFIG_PATH=.env.atlas npm run seed:admin'
   ```

   Verify the terminal says `Admin created:`, then remove the temporary credentials file and the Atlas IP entry if it is no longer needed. If you already migrated the admin account to Atlas, use its existing credentials instead. Existing local Docker data needs its own migration to Atlas.
6. Open the HTTPS URL Render assigns and append `/login/admin` to sign in. Verify `/healthz` returns an OK status, then check admin sign-in, team-member sign-in, task reports, and Excel downloads.
7. For Google sign-in, add the hosted callback URL (`https://YOUR-RENDER-HOST/api/auth/google/callback`) in Google Cloud. Add `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, and `GOOGLE_REDIRECT_URI` as environment variables in Render. Set the redirect variable to that same HTTPS callback URL and deploy again.

## Deploy to Vercel with MongoDB Atlas

1. Push the project to the Git repository linked to Vercel. In Vercel, set **Root Directory** to the directory that contains `package.json`, `vercel.json`, `index.html`, and `api/`. Choose Node.js **24.x**. The included `vercel.json` selects Vite, builds into `dist`, and routes the Express API through a Node.js Function.
2. Under **Environment Variables**, set `MONGODB_URI` to the Atlas connection string and `MONGODB_DB` to `talkisam`. Ensure Atlas permits traffic from the deployment. The local Docker URI cannot reach Atlas from Vercel.
3. Redeploy from the updated commit. Check that `/`, `/login/admin`, and `/login/user` load, and verify that `/api/auth/options` returns JSON. Seed the first Atlas admin from your Mac using Step 5 in the Render section if the Atlas database is fresh.
4. For Google sign-in, add the production HTTPS URL plus `/api/auth/google/callback` as an authorized Google redirect URI. Set `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, and the same `GOOGLE_REDIRECT_URI` in Vercel before redeploying.

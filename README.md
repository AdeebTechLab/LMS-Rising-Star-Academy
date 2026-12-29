# LMS Rising Star Academy

Responsive school management application with a React/Vite frontend, Express API, and MySQL database. The application provides separate Admin and Teacher sign-in roles.

## Requirements

- Node.js 20 or newer
- npm
- Access to the configured MySQL database

## Project layout

```text
LMS Rising Star Academy/
├── backend/       Express API, database connection, and setup script
├── database/      MySQL schema
└── frontend/      React and Vite application
```

## Database configuration

The backend reads database and API settings from `backend/.env`. This workspace is configured to connect to the Aiven MySQL database. Keep this file private; it contains credentials and must not be committed or shared.

If configuring another database, copy `backend/.env.example` to `backend/.env` and set the database host, port, user, password, database name, TLS setting, JWT secret, and frontend origin.

After configuring the environment, prepare the schema and initial accounts from PowerShell:

```powershell
cd "C:\Users\Adeeb\Downloads\LMS-Rising-Star-Academy\backend"
npm install
node setup-database.js
```

The setup script checks the database connection, creates missing schema objects, applies the subject archive-column migration, splits shared subjects into one subject row per class, and ensures the initial Admin and Teacher accounts exist. Existing account passwords are never reset by setup. If an initial account must be created, set `INITIAL_ADMIN_PASSWORD` and/or `INITIAL_TEACHER_PASSWORD` in `backend/.env` to a password before running the script — no password length or complexity restrictions are enforced anywhere in the app.

## Deploy to Render and Vercel

The backend is configured as a Render web service in `render.yaml`; the frontend is a Vite app configured for Vercel in `frontend/vercel.json`.

1. Push the repository to GitHub. Do not commit `backend/.env`; set production secrets in Render's environment settings instead.
2. In Render, create a Blueprint from the repository and review the `rsa-lms-api` web service. Set the prompted `DB_HOST`, `DB_USER`, `DB_PASSWORD`, `DB_NAME`, and `CORS_ORIGIN` values. Use the database provider's TLS requirements (`DB_SSL=true` for Aiven). Render generates `JWT_SECRET`.
3. Ensure the MySQL provider allows connections from Render. If its network access is IP-restricted, allow the outbound IPs shown in the Render service settings.
4. Deploy the backend and copy its public URL, for example `https://rsa-lms-api.onrender.com`.
5. In Vercel, import the same repository and set the project root directory to `frontend`. Use the Vite defaults (`npm run build`, output directory `dist`) and add `VITE_API_URL` with the backend URL followed by `/api`, e.g. `https://rsa-lms-api.onrender.com/api`.
6. Deploy the frontend, then set Render's `CORS_ORIGIN` to the exact Vercel site origin, e.g. `https://your-project.vercel.app` (no trailing slash). Redeploy/restart the Render service after changing it.
7. Check `https://<your-render-service>.onrender.com/api/health`, then sign in through the Vercel site. The initial Admin account must already exist in MySQL; run `node setup-database.js` locally with the production database settings if it has not been provisioned.

The frontend must use the deployed API URL; leaving `VITE_API_URL` unset makes it call localhost, which will not work for site visitors.

## Run the application

Start the backend in one PowerShell window:

```powershell
cd backend
npm install
npm run dev
```

The API runs at `http://127.0.0.1:5000`. To run without file watching, use `npm start` instead of `npm run dev`.

Start the frontend in a second PowerShell window:

```powershell
cd frontend
npm install
npm run dev
```

Open `http://127.0.0.1:5173` in a browser. Keep both terminals running while using the application.

## Login

Sign in using the Admin or Teacher email account provisioned in the database, and its current password. Students sign in with the portal email and password that the admin sets when registering or editing them. Usernames are not used to sign in. Use unique, strong passwords before storing real student or financial data.

The sign-in page also lets new teachers create an account using an email address. Public registration creates teacher accounts only. The first Admin account is provisioned through the database setup script; do not expose an unauthenticated admin-creation endpoint.

## Available modules

### Admin

- Dashboard and financial overview
- Class management
- Student Registration and search with student portal account creation (email and password) and password resets
- Daily class attendance
- Subject management with one subject list per class (each subject belongs to exactly one class), filters, editing, and archiving
- Test creation, teacher test creation, and class-wide result entry
- Teacher account creation, editing, deactivation, and class + subject pair assignments
- Monthly fee tracking, payment history, status filters, and WhatsApp reminders
- Combined income and expense ledger with summary totals and transaction filters
- Class/student attendance and test reports downloadable as PDFs

### Teacher

- Teacher dashboard
- Assigned class list with active student counts (classes come from the teacher's assigned class + subject pairs)
- Test results entry
- Test list
- Published results
- Profile information and sign-in email/password management

### Student

- Student dashboard with attendance and published-result summaries
- Own attendance record with totals, present percentage, and month filter
- Own fee status: monthly fee, paid/pending this month, total paid, and full payment history
- Own published test results with marks, totals, and percentages
- Profile details with class, enrolled courses, join dates, and sign-in email/password management

Students can only view their own attendance, fees, published results, and profile; all other API endpoints reject the student role. Teacher access is class-specific and subject-specific: each subject belongs to exactly one class, and a teacher only sees the students, attendance, tests, and results of the classes where they have an assigned subject. Two classes sharing a subject name (for example English in 9th and English in 10th) have separate subject records, so their data never overlaps. Teachers and students can update their sign-in email and password from My Profile by entering and confirming a new password. New passwords can be any non-empty value — no length or complexity restrictions are enforced (bcrypt internally hashes only the first 72 bytes, so longer passwords still work but are effectively truncated).
## Useful commands

Check backend availability:

```powershell
curl.exe -i http://127.0.0.1:5000/api/health
```

Run backend syntax checks and report PDF tests:

```powershell
cd "C:\Users\Adeeb\Downloads\LMS-Rising-Star-Academy\backend"
npm test
```

Build the frontend for production:

```powershell
cd "C:\Users\Adeeb\Downloads\LMS-Rising-Star-Academy\frontend"
npm run build
```

Preview the production frontend build locally:

```powershell
npm run preview
```

## Security notes

- Keep `backend/.env` private. If its database password or JWT secret has been exposed, rotate them in the database provider and update the environment file.
- Use a unique, long random `JWT_SECRET` outside local development.
- Do not use default or weak account passwords with real data.
- The frontend talks to the backend API; database credentials belong only in the backend environment.

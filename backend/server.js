require('dotenv').config();
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const { rateLimit } = require('express-rate-limit');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const path = require('path');
const fs = require('fs');
const db = require('./config/db');
const { authenticate, authorize } = require('./middleware/auth');
const { validReportDateRange, sendPdfReport, sendAssessmentResultsPdf } = require('./utils/report-pdf');
const { migrateClassScopedSubjects } = require('./utils/subject-class-migration');

const app = express();
app.use(helmet({ crossOriginResourcePolicy: false }));
const allowedOrigins = (process.env.CORS_ORIGIN || 'http://localhost:5173')
  .split(',')
  .map(origin => origin.trim())
  .filter(Boolean);
app.use(cors({
  origin: (origin, callback) => callback(null, !origin || allowedOrigins.includes(origin)),
  exposedHeaders: ['Content-Disposition']
}));
app.use(express.json({ limit: '10mb' }));
app.use('/api', rateLimit({ windowMs: 15 * 60 * 1000, limit: 300 }));

const registrationLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 10 });

async function logActivity(userId, action, details) {
  await db.execute('INSERT INTO activity_logs(user_id, action, details) VALUES (?, ?, ?)', [userId, action, details]);
}

// No password policy: any non-empty password is accepted (bcrypt itself only
// hashes the first 72 bytes, so longer input is silently truncated).
function isValidAccountPassword(password) {
  return typeof password==='string'&&password.length>0;
}

function isValidPasswordChange(password) {
  return typeof password==='string'&&password.length>0;
}

function isValidEmail(email) {
  return typeof email==='string'&&email.length<=150&&/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

async function studentEmailTaken(connection, email, excludeUserId) {
  const [rows] = await connection.execute('SELECT id FROM users WHERE LOWER(email)=? AND id<>? LIMIT 1', [email, excludeUserId || 0]);
  return rows.length > 0;
}

async function uniqueAccountUsername(connection, email) {
  const base = email.split('@')[0].toLowerCase().replace(/[^a-z0-9._-]/g, '').slice(0, 90) || 'student';
  const root = base.length >= 3 ? base : `${base}${Date.now().toString().slice(-6)}`;
  let candidate = root.slice(0, 100);
  for (let suffix = 2; suffix < 500; suffix++) {
    const [rows] = await connection.execute('SELECT id FROM users WHERE username=? LIMIT 1', [candidate]);
    if (!rows.length) return candidate;
    candidate = `${root.slice(0, 95)}-${suffix}`;
  }
  throw new Error('Unable to allocate an internal account identifier');
}

async function createStudentUser(connection, { email, password, fullName }) {
  const [roles] = await connection.execute("SELECT id FROM roles WHERE name='student' LIMIT 1");
  if (!roles.length) throw new Error('Student role is not configured');
  const username = await uniqueAccountUsername(connection, email);
  const [user] = await connection.execute(
    'INSERT INTO users(role_id,username,password_hash,full_name,email,active) VALUES (?,?,?,?,?,TRUE)',
    [roles[0].id, username, await bcrypt.hash(password, 12), fullName, email]
  );
  return { userId: user.insertId };
}

async function findStudentForUser(executor, userId) {
  const [rows] = await executor.execute(`
    SELECT s.id,s.serial_number,s.roll_number,s.registration_number,s.name,s.father_name,s.gender,
      s.date_of_birth,s.admission_date,s.address,s.status,s.guardian_phone,s.student_phone,s.monthly_fee,
      c.id class_id,c.name class_name,c.section,u.email
    FROM students s
    LEFT JOIN classes c ON c.id=s.class_id
    JOIN users u ON u.id=s.user_id
    WHERE s.user_id=? AND u.active=TRUE
    LIMIT 1`, [userId]);
  return rows[0] || null;
}

// A subject now belongs to exactly one class (subjects.class_id), so a teacher
// subject assignment is automatically class-specific: the teacher may only use
// the (class, subject) pair whose class matches the subject's own class.
async function teacherMayUseAssessment(executor, userId, classId, subjectId) {
  const [rows] = await executor.execute(`
    SELECT t.id
    FROM teachers t
    JOIN teacher_subject_assignments tsa ON tsa.teacher_id=t.id AND tsa.subject_id=?
    JOIN subjects s ON s.id=tsa.subject_id AND s.class_id=?
    WHERE t.user_id=? AND t.active=TRUE
    LIMIT 1
  `, [subjectId, classId, userId]);
  return rows.length > 0;
}

// A teacher may use a class only when at least one of their assigned subjects
// is taught in that class, so students of other classes stay invisible.
async function teacherMayUseClass(executor, userId, classId) {
  const [rows] = await executor.execute(`
    SELECT t.id
    FROM teachers t
    JOIN teacher_subject_assignments tsa ON tsa.teacher_id=t.id
    JOIN subjects s ON s.id=tsa.subject_id AND s.class_id=?
    WHERE t.user_id=? AND t.active=TRUE
    LIMIT 1
  `, [classId, userId]);
  return rows.length > 0;
}

app.get('/api/health', async (req, res) => {
  try {
    await db.query('SELECT 1');
    res.json({ ok: true, database: 'connected' });
  } catch (error) {
    res.status(503).json({ ok: false, database: 'unavailable' });
  }
});

app.get('/api/auth/classes', async (req, res, next) => {
  try {
    const [rows] = await db.execute('SELECT id,name,section FROM classes WHERE active=TRUE ORDER BY name');
    res.json(rows);
  } catch (error) { next(error); }
});

app.get('/api/auth/subjects', async (req, res, next) => {
  try {
    const classId = Number(req.query.classId);
    if (!Number.isInteger(classId) || classId <= 0) return res.status(400).json({ message: 'Select a valid class' });
    const [rows] = await db.execute(
      'SELECT s.id,s.name FROM subjects s WHERE s.class_id=? AND s.active=TRUE ORDER BY s.name',
      [classId]
    );
    res.json(rows);
  } catch (error) { next(error); }
});

app.post('/api/auth/register', registrationLimiter, async (req, res, next) => {
  const clean = (value, max) => typeof value === 'string' ? value.trim().slice(0, max) : '';
  const digits = value => clean(value, 30).replace(/\D/g, '');
  const name = clean(req.body.name, 150);
  const email = typeof req.body.email === 'string' ? req.body.email.trim().toLowerCase() : '';
  const password = typeof req.body.password === 'string' ? req.body.password : '';
  const role = req.body.role === 'student' ? 'student' : 'teacher';
  const fatherName = clean(req.body.father_name, 150);
  const address = clean(req.body.address, 1000);
  const phone = digits(req.body.phone);
  const guardianPhone = digits(req.body.guardian_phone);
  const studentPhone = digits(req.body.student_phone);
  const genderValue = clean(req.body.gender, 20);
  const gender = ['Male', 'Female'].includes(genderValue) ? genderValue : '';
  const admissionDate = /^\d{4}-\d{2}-\d{2}$/.test(clean(req.body.admission_date, 10)) ? clean(req.body.admission_date, 10) : '';
  const classId = req.body.class_id === '' || req.body.class_id === null || req.body.class_id === undefined ? null : Number(req.body.class_id);
  const requestedSubjects = role === 'student' && Array.isArray(req.body.subject_ids) ? req.body.subject_ids : [];
  const subjectIds = [...new Set(requestedSubjects.map(id => Number(id)))];

  if (!name) return res.status(400).json({ message: 'Name is required and must be 150 characters or fewer' });
  if (email.length > 150 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ message: 'Enter a valid email address' });
  if (!password) return res.status(400).json({ message: 'Password is required' });
  if (classId !== null && (!Number.isInteger(classId) || classId <= 0)) return res.status(400).json({ message: 'Select a valid class' });
  if (subjectIds.some(id => !Number.isInteger(id) || id <= 0)) return res.status(400).json({ message: 'Select valid subjects' });

  const passwordHash = await bcrypt.hash(password, 12);
  const connection = await db.getConnection();
  try {
    const [existing] = await connection.execute('SELECT id FROM users WHERE LOWER(email)=? LIMIT 1', [email]);
    if (existing.length) return res.status(409).json({ message: 'An account with that email already exists' });

    if (classId !== null) {
      const [classes] = await connection.execute('SELECT id FROM classes WHERE id=? AND active=TRUE LIMIT 1', [classId]);
      if (!classes.length) return res.status(400).json({ message: 'Selected class does not exist' });
    }

    if (subjectIds.length) {
      if (classId === null) return res.status(400).json({ message: 'Select a class before assigning subjects' });
      const placeholders = subjectIds.map(() => '?').join(',');
      const [availableSubjects]=await connection.execute(
        `SELECT id FROM subjects WHERE class_id=? AND id IN (${placeholders})`,
        [classId, ...subjectIds]
      );
      if (availableSubjects.length !== subjectIds.length) return res.status(400).json({ message: 'Every selected subject must be assigned to the selected class' });
    }

    const [roles] = await connection.execute('SELECT id FROM roles WHERE name=? LIMIT 1', [role]);
    if (!roles.length) throw new Error(`${role} role is not configured`);

    await connection.beginTransaction();
    const username = await uniqueAccountUsername(connection, email);
    const [user] = await connection.execute(
      'INSERT INTO users(role_id,username,password_hash,full_name,email,phone) VALUES (?,?,?,?,?,?)',
      [roles[0].id, username, passwordHash, name, email, phone || null]
    );
    if (role === 'teacher') {
      await connection.execute(
        'INSERT INTO teachers(user_id,name,father_name,phone,email,address) VALUES (?,?,?,?,?,?)',
        [user.insertId, name, fatherName || null, phone || null, email, address || null]
      );
    } else {
      const [sequence] = await connection.execute('SELECT COALESCE(MAX(CAST(serial_number AS UNSIGNED)),0)+1 AS next FROM students');
      const nextIdentifier = String(sequence[0].next).padStart(3, '0');
      const [student] = await connection.execute(
        `INSERT INTO students(user_id,serial_number,roll_number,registration_number,name,father_name,guardian_phone,student_phone,gender,class_id,admission_date,address,status)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,'active')`,
        [user.insertId, nextIdentifier, nextIdentifier, nextIdentifier, name, fatherName || null, guardianPhone || null, studentPhone || null, gender || null, classId, admissionDate || null, address || null]
      );
      if (classId !== null) await connection.execute('INSERT INTO student_class_history(student_id,class_id) VALUES (?,?)', [student.insertId, classId]);
      for (const subjectId of subjectIds) {
        await connection.execute('INSERT INTO student_subjects(student_id,subject_id) VALUES (?,?)', [student.insertId, subjectId]);
      }
    }
    await connection.commit();
    res.status(201).json({ message: 'Account created. You can now sign in.' });
  } catch (error) {
    await connection.rollback();
    if (error.code === 'ER_DUP_ENTRY') return res.status(409).json({ message: 'An account with that email already exists' });
    next(error);
  } finally {
    connection.release();
  }
});

app.post('/api/auth/login', async (req, res, next) => {
  try {
    const email = typeof req.body.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    const password = typeof req.body.password === 'string' ? req.body.password : '';
    if (!email || !password) return res.status(400).json({ message: 'Email and password are required' });
    const [rows] = await db.execute(
      `SELECT u.*, r.name AS role FROM users u JOIN roles r ON r.id=u.role_id WHERE LOWER(u.email)=? AND u.active=TRUE`,
      [email]
    );
    if (rows.length !== 1 || !(await bcrypt.compare(password, rows[0].password_hash))) {
      return res.status(401).json({ message: 'Invalid email or password' });
    }
    const user = rows[0];
    const token = jwt.sign({ id: user.id, role: user.role, name: user.full_name }, process.env.JWT_SECRET, { expiresIn: process.env.JWT_EXPIRES_IN || '8h' });
    await logActivity(user.id, 'login', `Logged in from ${req.ip}`);
    res.json({ token, user: { id: user.id, name: user.full_name, role: user.role, email: user.email } });
  } catch (error) { next(error); }
});

app.post('/api/auth/change-password', authenticate, async (req, res, next) => {
  try {
    const body = req.body || {};
    const currentPassword = typeof body.currentPassword === 'string' ? body.currentPassword : '';
    const newPassword = typeof body.newPassword === 'string' ? body.newPassword : '';
    if (!newPassword) return res.status(400).json({ message: 'New password is required' });
    const [rows] = await db.execute('SELECT password_hash FROM users WHERE id=?', [req.user.id]);
    if (!rows.length || !(await bcrypt.compare(currentPassword, rows[0].password_hash))) return res.status(400).json({ message: 'Current password is incorrect' });
    await db.execute('UPDATE users SET password_hash=? WHERE id=?', [await bcrypt.hash(newPassword, 12), req.user.id]);
    res.json({ message: 'Password changed successfully' });
  } catch (error) { next(error); }
});

app.put('/api/auth/account', authenticate, authorize('teacher','student'), async (req,res,next)=>{
  const body=req.body||{};
  const email=typeof body.email==='string'?body.email.trim().toLowerCase():'';
  const newPassword=typeof body.newPassword==='string'?body.newPassword:'';
  if(!isValidEmail(email)) return res.status(400).json({message:'Enter a valid email address'});
  if(!isValidPasswordChange(newPassword)) return res.status(400).json({message:'New password is required'});

  const connection=await db.getConnection();
  try{
    await connection.beginTransaction();
    const [users]=await connection.execute('SELECT email FROM users WHERE id=? AND active=TRUE LIMIT 1',[req.user.id]);
    if(!users.length){
      await connection.rollback();
      return res.status(404).json({message:'Account not found'});
    }
    const [existingEmails]=await connection.execute('SELECT id FROM users WHERE LOWER(email)=? AND id<>? LIMIT 1',[email,req.user.id]);
    if(existingEmails.length){
      await connection.rollback();
      return res.status(409).json({message:'This email is already used by another account'});
    }
    const [profiles]=req.user.role==='teacher'
      ?await connection.execute('SELECT id FROM teachers WHERE user_id=? AND active=TRUE LIMIT 1',[req.user.id])
      :await connection.execute('SELECT id FROM students WHERE user_id=? LIMIT 1',[req.user.id]);
    if(!profiles.length){
      await connection.rollback();
      return res.status(404).json({message:`${req.user.role==='teacher'?'Teacher':'Student'} profile not found`});
    }
    await connection.execute('UPDATE users SET email=?,password_hash=? WHERE id=?',[email,await bcrypt.hash(newPassword,12),req.user.id]);
    if(req.user.role==='teacher') await connection.execute('UPDATE teachers SET email=? WHERE user_id=?',[email,req.user.id]);
    await connection.commit();
    res.json({message:'Login details updated successfully',email});
  }catch(error){await connection.rollback();next(error);}finally{connection.release();}
});

app.get('/api/student/profile', authenticate, authorize('student'), async (req,res,next)=>{
  try{
    const student=await findStudentForUser(db,req.user.id);
    if(!student) return res.status(404).json({message:'Student profile not found'});
    const [subjects]=await db.execute(`SELECT sub.id,sub.name,sub.code
      FROM student_subjects ss JOIN subjects sub ON sub.id=ss.subject_id
      WHERE ss.student_id=? ORDER BY sub.name`,[student.id]);
    let classJoinedOn=null;
    if(student.class_id){
      const [history]=await db.execute(`SELECT DATE_FORMAT(MIN(changed_at),'%Y-%m-%d') joined_on
        FROM student_class_history WHERE student_id=? AND class_id=?`,[student.id,student.class_id]);
      classJoinedOn=history[0]?.joined_on||null;
    }
    const joinedOn=classJoinedOn||(student.admission_date?String(student.admission_date).slice(0,10):null);
    res.json({...student,subjects,class_joined_on:joinedOn});
  }catch(error){next(error);}
});

app.put('/api/student/profile', authenticate, authorize('student'), async (req,res,next)=>{
  try{
    const body=req.body||{};
    const name=typeof body.name==='string'?body.name.trim():'';
    const fatherName=typeof body.father_name==='string'?body.father_name.trim():'';
    const address=typeof body.address==='string'?body.address.trim():'';
    if(!name||name.length>150) return res.status(400).json({message:'Name is required and must be 150 characters or fewer'});
    if(fatherName.length>150) return res.status(400).json({message:'Father name must be 150 characters or fewer'});
    if(address.length>1000) return res.status(400).json({message:'Address must be 1000 characters or fewer'});
    const student=await findStudentForUser(db,req.user.id);
    if(!student) return res.status(404).json({message:'Student profile not found'});
    await db.execute('UPDATE students SET name=?,father_name=?,address=? WHERE id=?',[name,fatherName||null,address||null,student.id]);
    await db.execute('UPDATE users SET full_name=? WHERE id=?',[name,req.user.id]);
    res.json({message:'Profile updated successfully'});
  }catch(error){next(error);}
});

app.get('/api/student/fees', authenticate, authorize('student'), async (req,res,next)=>{
  try{
    const student=await findStudentForUser(db,req.user.id);
    if(!student) return res.status(404).json({message:'Student profile not found'});
    const [ownStructure]=await db.execute('SELECT monthly_fee FROM fee_structures WHERE student_id=?',[student.id]);
    const [classStructure]=student.class_id
      ?await db.execute('SELECT monthly_fee FROM fee_structures WHERE class_id=?',[student.class_id])
      :[[]];
    const monthlyFee=Number(ownStructure[0]?.monthly_fee??classStructure[0]?.monthly_fee??student.monthly_fee??0);
    const [payments]=await db.execute(`SELECT DATE_FORMAT(payment_date,'%Y-%m-%d') payment_date,amount,month,payment_method,receipt_number
      FROM fee_payments WHERE student_id=? ORDER BY payment_date DESC,id DESC`,[student.id]);
    const billingMonth=new Date().toISOString().slice(0,7);
    const totalPaid=payments.reduce((sum,payment)=>sum+Number(payment.amount),0);
    const paidThisMonth=payments
      .filter(payment=>String(payment.payment_date).slice(0,7)===billingMonth)
      .reduce((sum,payment)=>sum+Number(payment.amount),0);
    res.json({
      monthly_fee:monthlyFee,
      total_paid:totalPaid,
      paid_this_month:paidThisMonth,
      pending_this_month:Math.max(0,monthlyFee-paidThisMonth),
      payment_count:payments.length,
      last_payment_date:payments[0]?.payment_date||null,
      billing_month:billingMonth,
      payments
    });
  }catch(error){next(error);}
});

app.get('/api/student/attendance', authenticate, authorize('student'), async (req,res,next)=>{
  try{
    const student=await findStudentForUser(db,req.user.id);
    if(!student) return res.status(404).json({message:'Student profile not found'});
    const requestedMonth=typeof req.query.month==='string'?req.query.month:'';
    const monthFilter=/^\d{4}-(0[1-9]|1[0-2])$/.test(requestedMonth);
    let sql=`SELECT DATE_FORMAT(attendance_date,'%Y-%m-%d') attendance_date,status,
      DATE_FORMAT(marked_at,'%Y-%m-%d %h:%i %p') marked_at
      FROM attendance WHERE student_id=?`;
    const params=[student.id];
    if(monthFilter){
      const [year,month]=requestedMonth.split('-').map(Number);
      const nextMonth=month===12?`${year+1}-01-01`:`${year}-${String(month+1).padStart(2,'0')}-01`;
      sql+=' AND attendance_date>=? AND attendance_date<?';
      params.push(`${requestedMonth}-01`,nextMonth);
    }
    sql+=' ORDER BY attendance_date DESC,id DESC';
    const [records]=await db.execute(sql,params);
    const summary={
      present:records.filter(record=>record.status==='present').length,
      absent:records.filter(record=>record.status==='absent').length,
      leave:records.filter(record=>record.status==='leave').length,
      total:records.length
    };
    summary.percentage=summary.total?Math.round((100*summary.present/summary.total)*10)/10:null;
    res.json({
      student:{name:student.name,roll_number:student.roll_number,class_name:student.class_name,section:student.section},
      summary,records
    });
  }catch(error){next(error);}
});

app.get('/api/student/results', authenticate, authorize('student'), async (req,res,next)=>{
  try{
    const student=await findStudentForUser(db,req.user.id);
    if(!student) return res.status(404).json({message:'Student profile not found'});
    const [rows]=await db.execute(`
      SELECT r.id,a.id assessment_id,a.name assessment_name,a.examination_date,a.total_marks,
        sub.name subject_name,r.obtained_marks,
        DATE_FORMAT(r.uploaded_at,'%Y-%m-%d %h:%i %p') uploaded_at
      FROM results r
      JOIN assessments a ON a.id=r.assessment_id
      JOIN subjects sub ON sub.id=a.subject_id
      WHERE r.student_id=? AND a.status='published'
      ORDER BY a.examination_date DESC,a.id DESC`,[student.id]);
    const results=rows.map(row=>({
      ...row,
      examination_date:row.examination_date?String(row.examination_date).slice(0,10):null,
      percentage:Math.round((100*Number(row.obtained_marks)/Number(row.total_marks))*10)/10
    }));
    const percentages=results.map(row=>row.percentage);
    res.json({
      student:{name:student.name,roll_number:student.roll_number,class_name:student.class_name,section:student.section},
      summary:{
        tests:results.length,
        average:percentages.length?Math.round((percentages.reduce((sum,value)=>sum+value,0)/percentages.length)*10)/10:null,
        highest:percentages.length?Math.max(...percentages):null,
        lowest:percentages.length?Math.min(...percentages):null
      },
      results
    });
  }catch(error){next(error);}
});

app.get('/api/dashboard', authenticate, authorize('admin'), async (req, res, next) => {
  try {
    const [counts] = await db.execute(`
      SELECT
        (SELECT COUNT(*) FROM students WHERE status='active') AS students,
        (SELECT COUNT(*) FROM classes WHERE active=TRUE) AS classes,
        (SELECT COUNT(*) FROM teachers WHERE active=TRUE) AS teachers,
        (SELECT COUNT(*) FROM attendance WHERE attendance_date=CURDATE() AND status='present') AS present_today,
        (SELECT COUNT(*) FROM attendance WHERE attendance_date=CURDATE() AND status='absent') AS absent_today,
        (SELECT COUNT(*) FROM attendance WHERE attendance_date=CURDATE() AND status='leave') AS leave_today,
        COALESCE((SELECT SUM(amount) FROM fee_payments),0) AS fees_received,
        COALESCE((SELECT SUM(amount) FROM other_income),0) AS other_income,
        COALESCE((SELECT SUM(amount) FROM expenses),0) AS expenses
    `);
    const [recentStudents] = await db.execute(`SELECT s.id,s.name,s.roll_number,c.name AS class_name,s.created_at FROM students s LEFT JOIN classes c ON c.id=s.class_id ORDER BY s.id DESC LIMIT 6`);
    const [monthlyFees] = await db.execute(`SELECT DATE_FORMAT(payment_date,'%b') month_name, SUM(amount) total FROM fee_payments WHERE payment_date >= DATE_SUB(CURDATE(),INTERVAL 6 MONTH) GROUP BY month_name, MONTH(payment_date) ORDER BY MONTH(payment_date)`);
    const [monthlyExpenses] = await db.execute(`SELECT DATE_FORMAT(expense_date,'%b') month_name, SUM(amount) total FROM expenses WHERE expense_date >= DATE_SUB(CURDATE(),INTERVAL 6 MONTH) GROUP BY month_name, MONTH(expense_date) ORDER BY MONTH(expense_date)`);
    res.json({ ...counts[0], available_balance: Number(counts[0].fees_received)+Number(counts[0].other_income)-Number(counts[0].expenses), recentStudents, monthlyFees, monthlyExpenses });
  } catch (error) { next(error); }
});

app.get('/api/classes', authenticate, authorize('admin','teacher'), async (req, res, next) => {
  try {
    let scopeClause='WHERE c.active=TRUE';
    const params=[];
    if(req.user.role==='teacher'){
      scopeClause=`WHERE c.active=TRUE AND EXISTS (
        SELECT 1 FROM teacher_subject_assignments tsa
        JOIN subjects s ON s.id=tsa.subject_id AND s.class_id=c.id
        JOIN teachers t ON t.id=tsa.teacher_id
        WHERE t.user_id=? AND t.active=TRUE
      )`;
      params.push(req.user.id);
    }
    const [rows] = await db.execute(`SELECT c.*, (SELECT COUNT(*) FROM students s WHERE s.class_id=c.id AND s.status='active') student_count
      FROM classes c
      ${scopeClause}
      ORDER BY
        CASE WHEN LOWER(c.name) LIKE '%year%' THEN 1 ELSE 0 END,
        CAST(c.name AS UNSIGNED),
        c.name`, params);
    res.json(rows);
  } catch (error) { next(error); }
});
app.post('/api/classes', authenticate, authorize('admin'), async (req, res, next) => {
  try {
    const { name, section } = req.body;
    const normalizedName=name?.trim();
    const normalizedSection=typeof section==='string'&&section.trim()?section.trim():null;
    if (!normalizedName) return res.status(400).json({ message: 'Class name is required' });
    if(normalizedName.length>100) return res.status(400).json({message:'Class name must be 100 characters or fewer'});
    if(normalizedSection&&normalizedSection.length>50) return res.status(400).json({message:'Section must be 50 characters or fewer'});
    const [existing]=await db.execute(
      `SELECT id FROM classes
       WHERE active=TRUE
         AND LOWER(TRIM(name))=LOWER(TRIM(?))
         AND ((section IS NULL AND ? IS NULL) OR LOWER(TRIM(section))=LOWER(TRIM(?)))
       LIMIT 1`,
      [normalizedName,normalizedSection,normalizedSection]
    );
    if(existing.length) return res.status(409).json({message:'A class with this name and section already exists'});
    const [result] = await db.execute('INSERT INTO classes(name,section) VALUES (?,?)', [normalizedName, normalizedSection]);
    res.status(201).json({ id: result.insertId, name:normalizedName, section:normalizedSection });
  } catch (error) { next(error); }
});
app.put('/api/classes/:id', authenticate, authorize('admin'), async (req, res, next) => {
  try {
    const normalizedName=typeof req.body.name==='string'?req.body.name.trim():'';
    const normalizedSection=typeof req.body.section==='string'&&req.body.section.trim()?req.body.section.trim():null;
    if(!normalizedName) return res.status(400).json({message:'Class name is required'});
    if(normalizedName.length>100) return res.status(400).json({message:'Class name must be 100 characters or fewer'});
    if(normalizedSection&&normalizedSection.length>50) return res.status(400).json({message:'Section must be 50 characters or fewer'});
    const [existing]=await db.execute(
      `SELECT id FROM classes
       WHERE active=TRUE AND id<>?
         AND LOWER(TRIM(name))=LOWER(TRIM(?))
         AND ((section IS NULL AND ? IS NULL) OR LOWER(TRIM(section))=LOWER(TRIM(?)))
       LIMIT 1`,
      [req.params.id,normalizedName,normalizedSection,normalizedSection]
    );
    if(existing.length) return res.status(409).json({message:'A class with this name and section already exists'});
    await db.execute('UPDATE classes SET name=?, section=? WHERE id=?', [normalizedName, normalizedSection, req.params.id]);
    res.json({ message: 'Class updated' });
  } catch (error) { next(error); }
});
app.delete('/api/classes/:id', authenticate, authorize('admin'), async (req, res, next) => {
  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();
    const [classes] = await connection.execute('SELECT id FROM classes WHERE id=?',[req.params.id]);
    if (!classes.length) {
      await connection.rollback();
      return res.status(404).json({ message: 'Class not found' });
    }

    await connection.execute(`DELETE ss FROM student_subjects ss
      JOIN students s ON s.id=ss.student_id
      WHERE s.class_id=?`,[req.params.id]);
    await connection.execute('UPDATE students SET class_id=NULL WHERE class_id=?',[req.params.id]);
    await connection.execute('DELETE FROM student_class_history WHERE class_id=?',[req.params.id]);
    await connection.execute('DELETE FROM teacher_class_assignments WHERE class_id=?',[req.params.id]);
    await connection.execute('DELETE FROM class_subjects WHERE class_id=?',[req.params.id]);
    await connection.execute('DELETE FROM attendance WHERE class_id=?',[req.params.id]);

    const [assessmentIds] = await connection.execute('SELECT id FROM assessments WHERE class_id=?',[req.params.id]);
    for (const assessment of assessmentIds) {
      await connection.execute('DELETE FROM results WHERE assessment_id=?',[assessment.id]);
    }
    await connection.execute('DELETE FROM assessments WHERE class_id=?',[req.params.id]);
    // Remove this class's subjects (and any legacy test still pointing at them)
    // so teachers, students, and tests never keep a dangling class reference.
    await connection.execute(`DELETE r FROM results r
      JOIN assessments a ON a.id=r.assessment_id
      JOIN subjects s ON s.id=a.subject_id
      WHERE s.class_id=?`,[req.params.id]);
    await connection.execute(`DELETE a FROM assessments a
      JOIN subjects s ON s.id=a.subject_id
      WHERE s.class_id=?`,[req.params.id]);
    await connection.execute(`DELETE tsa FROM teacher_subject_assignments tsa
      JOIN subjects s ON s.id=tsa.subject_id
      WHERE s.class_id=?`,[req.params.id]);
    await connection.execute(`DELETE ss FROM student_subjects ss
      JOIN subjects s ON s.id=ss.subject_id
      WHERE s.class_id=?`,[req.params.id]);
    await connection.execute(`DELETE cs FROM class_subjects cs
      JOIN subjects s ON s.id=cs.subject_id
      WHERE s.class_id=?`,[req.params.id]);
    await connection.execute('DELETE FROM subjects WHERE class_id=?',[req.params.id]);
    await connection.execute('DELETE FROM fee_structures WHERE class_id=?',[req.params.id]);
    await connection.execute('DELETE FROM classes WHERE id=?',[req.params.id]);
    await connection.commit();
    res.json({ message: 'Class permanently deleted' });
  } catch (error) {
    await connection.rollback();
    next(error);
  } finally {
    connection.release();
  }
});

app.get('/api/students', authenticate, authorize('admin','teacher'), async (req, res, next) => {
  try {
    let sql = `SELECT s.*, c.name AS class_name,
      u.email account_email,
      (SELECT JSON_ARRAYAGG(ss.subject_id) FROM student_subjects ss WHERE ss.student_id=s.id) AS subject_ids
      FROM students s LEFT JOIN classes c ON c.id=s.class_id LEFT JOIN users u ON u.id=s.user_id WHERE 1=1`;
    const params = [];
    if (req.user.role==='teacher') {
      sql += ` AND EXISTS (SELECT 1 FROM teacher_subject_assignments tsa JOIN subjects sub ON sub.id=tsa.subject_id JOIN teachers t ON t.id=tsa.teacher_id WHERE t.user_id=? AND t.active=TRUE AND sub.class_id=s.class_id)`;
      params.push(req.user.id);
    }
    if (req.query.classId) { sql += ' AND s.class_id=?'; params.push(req.query.classId); }
    if (req.query.status) {
      if (!['active','inactive','completed'].includes(req.query.status)) return res.status(400).json({message:'Invalid student status filter'});
      sql += ' AND s.status=?';
      params.push(req.query.status);
    }
    if (req.query.search) { sql += ' AND (s.name LIKE ? OR s.roll_number LIKE ? OR s.registration_number LIKE ? OR s.father_name LIKE ? OR s.guardian_phone LIKE ? OR s.student_phone LIKE ? OR c.name LIKE ?)'; const q=`%${req.query.search}%`; params.push(q,q,q,q,q,q,q); }
    sql += ' ORDER BY s.serial_number LIMIT 500';
    const [rows] = await db.execute(sql, params);
    res.json(rows.map(row=>({
      ...row,
      subject_ids:Array.isArray(row.subject_ids)?row.subject_ids:
        typeof row.subject_ids==='string'?JSON.parse(row.subject_ids):[]
    })));
  } catch (error) { next(error); }
});
app.get('/api/students/:id/fee-status', authenticate, authorize('admin'), async (req,res,next)=>{
  try {
    const [students]=await db.execute('SELECT id,name,roll_number,monthly_fee FROM students WHERE id=?',[req.params.id]);
    if(!students.length) return res.status(404).json({message:'Student not found'});
    const [payments]=await db.execute(`SELECT amount,payment_date,month,payment_method,receipt_number
      FROM fee_payments WHERE student_id=? ORDER BY payment_date DESC,id DESC`,[req.params.id]);
    const totalPaid=payments.reduce((sum,payment)=>sum+Number(payment.amount),0);
    res.json({...students[0],paymentCount:payments.length,totalPaid,payments});
  } catch(error){next(error);}
});
app.post('/api/students/next-identifiers', authenticate, authorize('admin'), async (req, res, next) => {
  try {
    const [rows] = await db.execute(`SELECT COALESCE(MAX(CAST(serial_number AS UNSIGNED)),0)+1 AS next FROM students`);
    const next = String(rows[0].next).padStart(3,'0');
    res.json({ serial_number: next, roll_number: next, registration_number: next });
  } catch (error) { next(error); }
});
app.post('/api/students', authenticate, authorize('admin'), async (req, res, next) => {
  const s=req.body;
  const status=s.status||'active';
  if(!['active','inactive','completed'].includes(status)) return res.status(400).json({message:'Student status must be active, inactive, or completed'});
  const email=typeof s.email==='string'?s.email.trim().toLowerCase():'';
  const password=typeof s.password==='string'?s.password:'';
  if(!isValidEmail(email)) return res.status(400).json({message:'Enter a valid student email address'});
  if(!password) return res.status(400).json({message:'Portal password is required'});
  const requestedSubjects=s.subject_ids??[];
  if(!Array.isArray(requestedSubjects)) return res.status(400).json({message:'Student subjects must be a list'});
  const subjectIds=[...new Set(requestedSubjects.map(Number))];
  if(subjectIds.some(id=>!Number.isInteger(id)||id<=0)) return res.status(400).json({message:'Select valid subjects'});
  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();
    if(subjectIds.length){
      if(!s.class_id){
        await connection.rollback();
        return res.status(400).json({message:'Select a class before assigning subjects'});
      }
      const placeholders=subjectIds.map(()=>'?').join(',');
      const [availableSubjects]=await connection.execute(`SELECT id FROM subjects WHERE class_id=? AND id IN (${placeholders})`,[s.class_id,...subjectIds]);
      if(availableSubjects.length!==subjectIds.length){
        await connection.rollback();
        return res.status(400).json({message:'Every selected subject must be assigned to the selected class'});
      }
    }
    if(await studentEmailTaken(connection,email)){
      await connection.rollback();
      return res.status(409).json({message:'An account with that email already exists'});
    }
    const {userId}=await createStudentUser(connection,{email,password,fullName:s.name});
    const [result] = await connection.execute(`INSERT INTO students(user_id,serial_number,roll_number,registration_number,name,father_name,guardian_phone,student_phone,date_of_birth,gender,class_id,admission_date,address,monthly_fee,status) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [userId,s.serial_number,s.roll_number,s.registration_number,s.name,s.father_name||'',s.guardian_phone||'',s.student_phone||'',s.date_of_birth||null,s.gender||'',s.class_id||null,s.admission_date||null,s.address||'',s.monthly_fee||0,status]);
    if (s.class_id) await connection.execute('INSERT INTO student_class_history(student_id,class_id) VALUES (?,?)',[result.insertId,s.class_id]);
    for(const subjectId of subjectIds) await connection.execute('INSERT INTO student_subjects(student_id,subject_id) VALUES (?,?)',[result.insertId,subjectId]);
    await connection.commit();
    res.status(201).json({ id: result.insertId, message:'Student registered' });
  } catch (error) { await connection.rollback(); next(error); } finally { connection.release(); }
});
app.put('/api/students/:id', authenticate, authorize('admin'), async (req, res, next) => {
  const connection=await db.getConnection();
  try {
    const s=req.body;
    const status=s.status||'active';
    if(!['active','inactive','completed'].includes(status)) return res.status(400).json({message:'Student status must be active, inactive, or completed'});
    const requestedSubjects=s.subject_ids??[];
    if(!Array.isArray(requestedSubjects)) return res.status(400).json({message:'Student subjects must be a list'});
    const subjectIds=[...new Set(requestedSubjects.map(Number))];
    if(subjectIds.some(id=>!Number.isInteger(id)||id<=0)) return res.status(400).json({message:'Select valid subjects'});
    const email=typeof s.email==='string'?s.email.trim().toLowerCase():'';
    const password=typeof s.password==='string'?s.password:'';
    await connection.beginTransaction();
    const [existing]=await connection.execute('SELECT id,user_id FROM students WHERE id=?',[req.params.id]);
    if(!existing.length){
      await connection.rollback();
      return res.status(404).json({message:'Student not found'});
    }
    const linkedUserId=existing[0].user_id?Number(existing[0].user_id):null;
    if(!linkedUserId){
      if(!isValidEmail(email)){
        await connection.rollback();
        return res.status(400).json({message:'Enter a valid student email address'});
      }
      if(!password){
        await connection.rollback();
        return res.status(400).json({message:'Portal password is required'});
      }
      if(await studentEmailTaken(connection,email)){
        await connection.rollback();
        return res.status(409).json({message:'An account with that email already exists'});
      }
    }else{
      if(email&&!isValidEmail(email)){
        await connection.rollback();
        return res.status(400).json({message:'Enter a valid student email address'});
      }
      if(email&&await studentEmailTaken(connection,email,linkedUserId)){
        await connection.rollback();
        return res.status(409).json({message:'An account with that email already exists'});
      }
    }
    if(subjectIds.length){
      if(!s.class_id){
        await connection.rollback();
        return res.status(400).json({message:'Select a class before assigning subjects'});
      }
      const placeholders=subjectIds.map(()=>'?').join(',');
      const [availableSubjects]=await connection.execute(`SELECT id FROM subjects WHERE class_id=? AND id IN (${placeholders})`,[s.class_id,...subjectIds]);
      if(availableSubjects.length!==subjectIds.length){
        await connection.rollback();
        return res.status(400).json({message:'Every selected subject must be assigned to the selected class'});
      }
    }
    let accountUserId=linkedUserId;
    if(!linkedUserId){
      const created=await createStudentUser(connection,{email,password,fullName:s.name});
      accountUserId=created.userId;
    }else{
      if(password) await connection.execute('UPDATE users SET password_hash=? WHERE id=?',[await bcrypt.hash(password,12),linkedUserId]);
      await connection.execute('UPDATE users SET email=?,full_name=?,active=TRUE WHERE id=?',[email||null,s.name,linkedUserId]);
    }
    await connection.execute(`UPDATE students SET user_id=?,serial_number=?,roll_number=?,registration_number=?,name=?,father_name=?,guardian_phone=?,student_phone=?,gender=?,class_id=?,admission_date=?,address=?,status=? WHERE id=?`,
      [accountUserId,s.serial_number,s.roll_number,s.registration_number,s.name,s.father_name||'',s.guardian_phone||'',s.student_phone||'',s.gender||'',s.class_id||null,s.admission_date||null,s.address||'',status,req.params.id]);
    if (s.class_id) await connection.execute('INSERT IGNORE INTO student_class_history(student_id,class_id) VALUES (?,?)',[req.params.id,s.class_id]);
    await connection.execute('DELETE FROM student_subjects WHERE student_id=?',[req.params.id]);
    for(const subjectId of subjectIds) await connection.execute('INSERT INTO student_subjects(student_id,subject_id) VALUES (?,?)',[req.params.id,subjectId]);
    await connection.commit();
    res.json({ message:'Student updated' });
  } catch (error) { await connection.rollback(); next(error); }
  finally { connection.release(); }
});
app.delete('/api/students/:id', authenticate, authorize('admin'), async (req, res, next) => {
  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();
    const [students] = await connection.execute('SELECT id,user_id FROM students WHERE id=?',[req.params.id]);
    if (!students.length) {
      await connection.rollback();
      return res.status(404).json({ message: 'Student not found' });
    }
    if (students[0].user_id) {
      await connection.execute('UPDATE users SET active=FALSE WHERE id=?',[students[0].user_id]);
    }

    const [references] = await connection.execute(
      `SELECT TABLE_NAME, COLUMN_NAME
       FROM information_schema.KEY_COLUMN_USAGE
       WHERE TABLE_SCHEMA=DATABASE()
         AND REFERENCED_TABLE_NAME='students'
         AND REFERENCED_COLUMN_NAME='id'`
    );
    for (const reference of references) {
      await connection.execute(
        `DELETE FROM \`${reference.TABLE_NAME}\` WHERE \`${reference.COLUMN_NAME}\`=?`,
        [req.params.id]
      );
    }
    await connection.execute('DELETE FROM students WHERE id=?',[req.params.id]);
    await connection.commit();
    res.json({ message: 'Student and linked data permanently deleted' });
  } catch (error) {
    await connection.rollback();
    next(error);
  } finally {
    connection.release();
  }
});

app.post('/api/students/:id/account', authenticate, authorize('admin'), async (req,res,next)=>{
  const connection=await db.getConnection();
  try{
    await connection.beginTransaction();
    const [students]=await connection.execute('SELECT id,user_id,name FROM students WHERE id=?',[req.params.id]);
    if(!students.length){await connection.rollback();return res.status(404).json({message:'Student not found'});}
    const password=typeof req.body.password==='string'?req.body.password:'';
    const email=typeof req.body.email==='string'?req.body.email.trim().toLowerCase():'';
    if(!password){
      await connection.rollback();
      return res.status(400).json({message:'Portal password is required'});
    }
    if(students[0].user_id){
      const linkedUserId=Number(students[0].user_id);
      if(email&&!isValidEmail(email)){await connection.rollback();return res.status(400).json({message:'Enter a valid student email address'});}
      if(email&&await studentEmailTaken(connection,email,linkedUserId)){await connection.rollback();return res.status(409).json({message:'An account with that email already exists'});}
      await connection.execute('UPDATE users SET password_hash=?,active=TRUE WHERE id=?',[await bcrypt.hash(password,12),linkedUserId]);
      if(email) await connection.execute('UPDATE users SET email=? WHERE id=?',[email,linkedUserId]);
    }else{
      if(!isValidEmail(email)){await connection.rollback();return res.status(400).json({message:'Enter a valid student email address'});}
      if(await studentEmailTaken(connection,email)){await connection.rollback();return res.status(409).json({message:'An account with that email already exists'});}
      const {userId}=await createStudentUser(connection,{email,password,fullName:students[0].name});
      await connection.execute('UPDATE students SET user_id=? WHERE id=?',[userId,students[0].id]);
    }
    await connection.commit();
    res.json({message:'Student login account saved'});
  }catch(error){await connection.rollback();next(error);}finally{connection.release();}
});

app.get('/api/subjects', authenticate, authorize('admin','teacher','student'), async (req,res,next)=>{
  try {
    let classFilter='';
    const params=[];
    if(req.user.role==='student'){
      const student=await findStudentForUser(db,req.user.id);
      if(!student) return res.status(404).json({message:'Student profile not found'});
      if(!student.class_id) return res.status(404).json({message:'The student is not assigned to a class'});
      classFilter=' AND s.class_id=?';
      params.push(student.class_id);
    }
    const [rows]=await db.execute(`SELECT s.id,s.name,s.code,s.maximum_marks,s.class_id,
      c.id AS linked_class_id,
      CONCAT(c.name, IF(c.section IS NULL OR c.section='', '', CONCAT(' - ', c.section))) AS class_names
      FROM subjects s
      LEFT JOIN classes c ON c.id=s.class_id AND c.active=TRUE
      WHERE s.active=TRUE AND s.class_id IS NOT NULL${classFilter}
      ORDER BY s.name`,params);
    res.json(rows.map(row=>({...row,classIds:row.linked_class_id?[Number(row.linked_class_id)]:[],classNames:row.class_names||''})));
  } catch(error){next(error);}
});
app.post('/api/subjects', authenticate, authorize('admin'), async (req,res,next)=>{
  const name=typeof req.body.name==='string'?req.body.name.trim():'';
  const requestedClassIds=req.body.classIds;
  if(!name||name.length>100) return res.status(400).json({message:'Subject name is required and must be 100 characters or fewer'});
  if(!Array.isArray(requestedClassIds)||!requestedClassIds.length) return res.status(400).json({message:'Select at least one class'});
  const classIds=[...new Set(requestedClassIds.map(Number))];
  if(classIds.length>100||classIds.some(id=>!Number.isInteger(id)||id<=0)) return res.status(400).json({message:'Select valid classes'});

  const connection=await db.getConnection();
  try {
    await connection.beginTransaction();
    const placeholders=classIds.map(()=>'?').join(',');
    const [classes]=await connection.execute(`SELECT id FROM classes WHERE active=TRUE AND id IN (${placeholders})`,classIds);
    if(classes.length!==classIds.length){
      await connection.rollback();
      return res.status(400).json({message:'One or more selected classes are unavailable'});
    }
    // Every subject belongs to a single class: one subject row per class even
    // when several classes share the same subject name.
    const createdIds=[];
    for(const classId of classIds){
      const [existing]=await connection.execute(
        'SELECT id FROM subjects WHERE class_id=? AND LOWER(TRIM(name))=LOWER(TRIM(?)) LIMIT 1',
        [classId,name]
      );
      if(existing.length) continue;
      const [subject]=await connection.execute('INSERT INTO subjects(name,code,maximum_marks,class_id) VALUES (?,NULL,100,?)',[name,classId]);
      await connection.execute('INSERT IGNORE INTO class_subjects(class_id,subject_id) VALUES (?,?)',[classId,subject.insertId]);
      createdIds.push(subject.insertId);
    }
    if(!createdIds.length){
      await connection.rollback();
      return res.status(409).json({message:'A subject with this name already exists in the selected class'});
    }
    await connection.commit();
    res.status(201).json({id:createdIds[0],name,classIds});
  } catch(error){await connection.rollback();next(error);} finally{connection.release();}
});
app.put('/api/subjects/:id', authenticate, authorize('admin'), async (req,res,next)=>{
  const name=typeof req.body.name==='string'?req.body.name.trim():'';
  const requestedClassIds=req.body.classIds;
  if(!name||name.length>100) return res.status(400).json({message:'Subject name is required and must be 100 characters or fewer'});
  if(!Array.isArray(requestedClassIds)||!requestedClassIds.length) return res.status(400).json({message:'Select at least one class'});
  const classIds=[...new Set(requestedClassIds.map(Number))];
  if(classIds.length>100||classIds.some(id=>!Number.isInteger(id)||id<=0)) return res.status(400).json({message:'Select valid classes'});
  if(classIds.length!==1) return res.status(400).json({message:'Each subject belongs to exactly one class. Remove the subject from this class instead of moving it.'});

  const connection=await db.getConnection();
  try {
    await connection.beginTransaction();
    const [existing]=await connection.execute('SELECT id,class_id FROM subjects WHERE id=? AND active=TRUE FOR UPDATE',[req.params.id]);
    if(!existing.length){
      await connection.rollback();
      return res.status(404).json({message:'Active subject not found'});
    }
    const currentClassId=existing[0].class_id?Number(existing[0].class_id):null;
    if(currentClassId!==null&&currentClassId!==classIds[0]){
      await connection.rollback();
      return res.status(400).json({message:`"${name}" already belongs to another class. Each class keeps its own subject.`});
    }
    const [classes]=await connection.execute('SELECT id FROM classes WHERE active=TRUE AND id=?',[classIds[0]]);
    if(!classes.length){
      await connection.rollback();
      return res.status(400).json({message:'One or more selected classes are unavailable'});
    }
    const [duplicate]=await connection.execute(
      'SELECT id FROM subjects WHERE class_id=? AND id<>? AND LOWER(TRIM(name))=LOWER(TRIM(?)) LIMIT 1',
      [classIds[0],req.params.id,name]
    );
    if(duplicate.length){
      await connection.rollback();
      return res.status(409).json({message:'A subject with this name already exists in this class'});
    }
    if(currentClassId===null){
      await connection.execute('UPDATE subjects SET name=?,class_id=? WHERE id=?',[name,classIds[0],req.params.id]);
      await connection.execute('INSERT IGNORE INTO class_subjects(class_id,subject_id) VALUES (?,?)',[classIds[0],req.params.id]);
    }else{
      await connection.execute('UPDATE subjects SET name=? WHERE id=?',[name,req.params.id]);
    }
    await connection.commit();
    res.json({message:'Subject updated'});
  } catch(error){await connection.rollback();next(error);} finally{connection.release();}
});
app.delete('/api/subjects/:id', authenticate, authorize('admin'), async (req,res,next)=>{
  const connection=await db.getConnection();
  try {
    const subjectId=Number(req.params.id);
    if(!Number.isInteger(subjectId)||subjectId<=0){
      return res.status(400).json({message:'Select a valid subject'});
    }
    await connection.beginTransaction();
    const [subjects]=await connection.execute('SELECT id FROM subjects WHERE id=?',[subjectId]);
    if(!subjects.length){
      await connection.rollback();
      return res.status(404).json({message:'Subject not found'});
    }
    const [assessmentIds]=await connection.execute('SELECT id FROM assessments WHERE subject_id=?',[subjectId]);
    if(assessmentIds.length){
      const placeholders=assessmentIds.map(()=>'?').join(',');
      const ids=assessmentIds.map(item=>item.id);
      await connection.execute(`DELETE FROM results WHERE assessment_id IN (${placeholders})`,ids);
    }
    await connection.execute('DELETE FROM assessments WHERE subject_id=?',[subjectId]);
    await connection.execute('DELETE FROM class_subjects WHERE subject_id=?',[subjectId]);
    await connection.execute('DELETE FROM teacher_subject_assignments WHERE subject_id=?',[subjectId]);
    await connection.execute('DELETE FROM student_subjects WHERE subject_id=?',[subjectId]);
    await connection.execute('DELETE FROM subjects WHERE id=?',[subjectId]);
    await connection.commit();
    res.json({message:'Subject permanently deleted with its tests and marks'});
  } catch(error){await connection.rollback();next(error);} finally{connection.release();}
});

app.get('/api/teacher/assignments', authenticate, authorize('teacher'), async (req,res,next)=>{
  try {
    const [teachers]=await db.execute('SELECT id FROM teachers WHERE user_id=? AND active=TRUE',[req.user.id]);
    if(!teachers.length) return res.status(403).json({message:'Teacher account is unavailable'});
    const teacherId=teachers[0].id;
    const [classes]=await db.execute(`SELECT DISTINCT c.id,c.name,c.section,
      (SELECT COUNT(*) FROM students s WHERE s.class_id=c.id AND s.status='active') student_count
      FROM teacher_subject_assignments tsa
      JOIN subjects s ON s.id=tsa.subject_id
      JOIN classes c ON c.id=s.class_id
      WHERE tsa.teacher_id=? AND c.active=TRUE
      ORDER BY
        CASE WHEN LOWER(c.name) LIKE '%year%' THEN 1 ELSE 0 END,
        CAST(c.name AS UNSIGNED),
        c.name`,[teacherId]);
    const [subjects]=await db.execute(`SELECT s.id,s.name,s.class_id,
      c.name class_name,c.section class_section
      FROM teacher_subject_assignments tsa
      JOIN subjects s ON s.id=tsa.subject_id
      LEFT JOIN classes c ON c.id=s.class_id
      WHERE tsa.teacher_id=? AND s.active=TRUE
      ORDER BY s.name`,[teacherId]);
    const [students]=await db.execute(`SELECT DISTINCT s.id,s.serial_number,s.roll_number,s.registration_number,
      s.name,s.father_name,s.guardian_phone,c.id class_id,c.name class_name,c.section,
      (SELECT GROUP_CONCAT(DISTINCT sub.name ORDER BY sub.name SEPARATOR ', ')
       FROM student_subjects ss
       JOIN subjects sub ON sub.id=ss.subject_id
       JOIN teacher_subject_assignments tsa ON tsa.subject_id=sub.id
       WHERE ss.student_id=s.id AND tsa.teacher_id=? AND sub.class_id=s.class_id) subject_names,
      (SELECT GROUP_CONCAT(DISTINCT sub.id ORDER BY sub.id SEPARATOR ',')
       FROM student_subjects ss
       JOIN subjects sub ON sub.id=ss.subject_id
       JOIN teacher_subject_assignments tsa ON tsa.subject_id=sub.id
       WHERE ss.student_id=s.id AND tsa.teacher_id=? AND sub.class_id=s.class_id) subject_ids
      FROM students s
      JOIN classes c ON c.id=s.class_id
      JOIN teacher_subject_assignments tsa ON tsa.teacher_id=?
      JOIN subjects assigned_subject ON assigned_subject.id=tsa.subject_id AND assigned_subject.class_id=s.class_id
      WHERE s.status='active' AND c.active=TRUE
      ORDER BY
        CAST(s.serial_number AS UNSIGNED),
        s.roll_number`,[teacherId,teacherId,teacherId]);
    res.json({
      classes,
      subjects:subjects.map(subject=>({
        ...subject,
        classIds:subject.class_id?[Number(subject.class_id)]:[],
        classNames:subject.class_name?`${subject.class_name}${subject.class_section?` - ${subject.class_section}`:''}`:''
      })),
      students:students.map(student=>({
        ...student,
        subject_ids:student.subject_ids?String(student.subject_ids).split(',').map(Number):[]
      }))
    });
  } catch(error){next(error);}
});

app.get('/api/teacher/profile', authenticate, authorize('teacher'), async (req,res,next)=>{
  try{
    const [rows]=await db.execute(`SELECT t.name,t.father_name,t.phone,t.email,t.address,t.active
      FROM teachers t JOIN users u ON u.id=t.user_id
      WHERE t.user_id=? AND t.active=TRUE AND u.active=TRUE LIMIT 1`,[req.user.id]);
    if(!rows.length) return res.status(404).json({message:'Teacher profile not found'});
    res.json(rows[0]);
  }catch(error){next(error);}
});

app.put('/api/teacher/profile', authenticate, authorize('teacher'), async (req,res,next)=>{
  const body=req.body||{};
  const name=typeof body.name==='string'?body.name.trim():'';
  const fatherName=typeof body.father_name==='string'?body.father_name.trim():'';
  const phone=typeof body.phone==='string'?body.phone.trim():'';
  const address=typeof body.address==='string'?body.address.trim():'';
  if(!name||name.length>150) return res.status(400).json({message:'Name is required and must be 150 characters or fewer'});
  if(fatherName.length>150) return res.status(400).json({message:'Father name must be 150 characters or fewer'});
  if(phone.length>30) return res.status(400).json({message:'Phone must be 30 characters or fewer'});
  if(address.length>1000) return res.status(400).json({message:'Address must be 1000 characters or fewer'});
  const connection=await db.getConnection();
  try{
    await connection.beginTransaction();
    const [teachers]=await connection.execute(`SELECT t.id,t.email FROM teachers t JOIN users u ON u.id=t.user_id
      WHERE t.user_id=? AND t.active=TRUE AND u.active=TRUE LIMIT 1`,[req.user.id]);
    if(!teachers.length){
      await connection.rollback();
      return res.status(404).json({message:'Teacher profile not found'});
    }
    if(typeof body.email==='string'&&body.email.trim().toLowerCase()!==String(teachers[0].email||'').toLowerCase()){
      await connection.rollback();
      return res.status(400).json({message:'Use Login & Security to change your sign-in email'});
    }
    await connection.execute('UPDATE teachers SET name=?,father_name=?,phone=?,address=? WHERE id=?',[name,fatherName||null,phone||null,address||null,teachers[0].id]);
    await connection.execute('UPDATE users SET full_name=?,phone=? WHERE id=?',[name,phone||null,req.user.id]);
    await connection.commit();
    res.json({message:'Profile updated successfully',profile:{name,father_name:fatherName,phone,email:teachers[0].email,address,active:true}});
  }catch(error){await connection.rollback();next(error);}finally{connection.release();}
});

app.get('/api/teachers', authenticate, authorize('admin'), async (req,res,next)=>{ try { const [rows]=await db.execute(`SELECT t.*,
  (SELECT JSON_ARRAYAGG(class_id) FROM (SELECT class_id FROM teacher_class_assignments WHERE teacher_id=t.id) ca) AS class_ids,
  (SELECT JSON_ARRAYAGG(subject_id) FROM (SELECT subject_id FROM teacher_subject_assignments WHERE teacher_id=t.id) sa) AS subject_ids
  FROM teachers t LEFT JOIN users u ON u.id=t.user_id WHERE t.active=TRUE ORDER BY t.name`);
  const parseIds=(value)=>{ if(Array.isArray(value)) return value; if(typeof value==='string'){try{return JSON.parse(value)||[];}catch{return []}} return []; };
  res.json(rows.map(r=>({...r,classIds:parseIds(r.class_ids),subjectIds:parseIds(r.subject_ids)}))); } catch(error){next(error);} });
app.post('/api/teachers', authenticate, authorize('admin'), async (req,res,next)=>{
  const t=req.body||{};
  const email=typeof t.email==='string'?t.email.trim().toLowerCase():'';
  if(!email||email.length>150||!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({message:'Enter a valid email address'});
  if(!isValidAccountPassword(t.password)) return res.status(400).json({message:'Teacher password is required'});
  const classIds=[...new Set((Array.isArray(t.classIds)?t.classIds:[]).map(Number))];
  const subjectIds=[...new Set((Array.isArray(t.subjectIds)?t.subjectIds:[]).map(Number))];
  if(classIds.some(id=>!Number.isInteger(id)||id<=0)) return res.status(400).json({message:'Select valid classes'});
  if(subjectIds.some(id=>!Number.isInteger(id)||id<=0)) return res.status(400).json({message:'Select valid subjects'});
  const connection=await db.getConnection();
  try {
    await connection.beginTransaction();
    const [role]=await connection.execute("SELECT id FROM roles WHERE name='teacher'");
    if(!role.length) throw new Error('Teacher role is not configured');
    const [existingEmails]=await connection.execute('SELECT id FROM users WHERE LOWER(email)=? LIMIT 1',[email]);
    if(existingEmails.length){
      await connection.rollback();
      return res.status(409).json({message:'This email is already used by another account'});
    }
    if(classIds.length){
      const placeholders=classIds.map(()=>'?').join(',');
      const [classes]=await connection.execute(`SELECT id FROM classes WHERE id IN (${placeholders})`,classIds);
      if(classes.length!==classIds.length){
        await connection.rollback();
        return res.status(400).json({message:'One or more selected classes are unavailable'});
      }
    }
    if(subjectIds.length){
      const placeholders=subjectIds.map(()=>'?').join(',');
      const [subjects]=await connection.execute(`SELECT id FROM subjects WHERE id IN (${placeholders})`,subjectIds);
      if(subjects.length!==subjectIds.length){
        await connection.rollback();
        return res.status(400).json({message:'One or more selected subjects are unavailable'});
      }
    }
    const hash=await bcrypt.hash(t.password,12);
    const username=await uniqueAccountUsername(connection,email);
    const [u]=await connection.execute('INSERT INTO users(role_id,username,password_hash,full_name,email,phone) VALUES (?,?,?,?,?,?)',[role[0].id,username,hash,t.name,email,t.phone]);
    const [teacher]=await connection.execute('INSERT INTO teachers(user_id,name,father_name,phone,email,address) VALUES (?,?,?,?,?,?)',[u.insertId,t.name,t.father_name,t.phone,email,t.address]);
    for(const classId of classIds) await connection.execute('INSERT IGNORE INTO teacher_class_assignments VALUES (?,?)',[teacher.insertId,classId]);
    // Each subject belongs to one class, so every subject assignment is a
    // class-specific + subject-specific teaching assignment.
    for(const subjectId of subjectIds) await connection.execute('INSERT IGNORE INTO teacher_subject_assignments VALUES (?,?)',[teacher.insertId,subjectId]);
    await connection.commit(); res.status(201).json({id:teacher.insertId,message:'Teacher created'});
  } catch(error){await connection.rollback();next(error);} finally{connection.release();}
});
app.put('/api/teachers/:id', authenticate, authorize('admin'), async (req,res,next)=>{
  const t=req.body||{};
  const email=typeof t.email==='string'?t.email.trim().toLowerCase():'';
  if(!email||email.length>150||!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({message:'Enter a valid email address'});
  if(t.password&&!isValidAccountPassword(t.password)) return res.status(400).json({message:'New password is required'});
  const classIds=[...new Set((Array.isArray(t.classIds)?t.classIds:[]).map(Number))];
  const subjectIds=[...new Set((Array.isArray(t.subjectIds)?t.subjectIds:[]).map(Number))];
  if(classIds.some(id=>!Number.isInteger(id)||id<=0)) return res.status(400).json({message:'Select valid classes'});
  if(subjectIds.some(id=>!Number.isInteger(id)||id<=0)) return res.status(400).json({message:'Select valid subjects'});
  const connection=await db.getConnection();
  try {
    await connection.beginTransaction();
    const [teachers]=await connection.execute('SELECT user_id FROM teachers WHERE id=?',[req.params.id]);
    if(!teachers.length){
      await connection.rollback();
      return res.status(404).json({message:'Teacher not found'});
    }
    if(classIds.length){
      const placeholders=classIds.map(()=>'?').join(',');
      const [classes]=await connection.execute(`SELECT id FROM classes WHERE id IN (${placeholders})`,classIds);
      if(classes.length!==classIds.length){
        await connection.rollback();
        return res.status(400).json({message:'One or more selected classes are unavailable'});
      }
    }
    if(subjectIds.length){
      const placeholders=subjectIds.map(()=>'?').join(',');
      const [subjects]=await connection.execute(`SELECT id FROM subjects WHERE id IN (${placeholders})`,subjectIds);
      if(subjects.length!==subjectIds.length){
        await connection.rollback();
        return res.status(400).json({message:'One or more selected subjects are unavailable'});
      }
    }
    const [existingEmails]=await connection.execute('SELECT id FROM users WHERE LOWER(email)=? AND id<>? LIMIT 1',[email,teachers[0].user_id||0]);
    if(existingEmails.length){
      await connection.rollback();
      return res.status(409).json({message:'This email is already used by another account'});
    }
    await connection.execute('UPDATE teachers SET name=?,father_name=?,phone=?,email=?,address=?,active=? WHERE id=?',[t.name,t.father_name||null,t.phone||null,email,t.address||null,t.active===false?false:true,req.params.id]);
    if(teachers[0].user_id){
      if(t.password){
        await connection.execute('UPDATE users SET full_name=?,email=?,phone=?,password_hash=?,active=? WHERE id=?',[t.name,email,t.phone||null,await bcrypt.hash(t.password,12),t.active===false?false:true,teachers[0].user_id]);
      }else{
        await connection.execute('UPDATE users SET full_name=?,email=?,phone=?,active=? WHERE id=?',[t.name,email,t.phone||null,t.active===false?false:true,teachers[0].user_id]);
      }
    }
    await connection.execute('DELETE FROM teacher_class_assignments WHERE teacher_id=?',[req.params.id]);
    await connection.execute('DELETE FROM teacher_subject_assignments WHERE teacher_id=?',[req.params.id]);
    for(const classId of classIds) await connection.execute('INSERT IGNORE INTO teacher_class_assignments VALUES (?,?)',[req.params.id,classId]);
    // Each subject belongs to one class, so every subject assignment is a
    // class-specific + subject-specific teaching assignment.
    for(const subjectId of subjectIds) await connection.execute('INSERT IGNORE INTO teacher_subject_assignments VALUES (?,?)',[req.params.id,subjectId]);
    await connection.commit();
    res.json({message:'Teacher updated'});
  } catch(error){await connection.rollback();next(error);} finally{connection.release();}
});
app.delete('/api/teachers/:id', authenticate, authorize('admin'), async (req,res,next)=>{
  const connection=await db.getConnection();
  try {
    const teacherId=Number(req.params.id);
    if(!Number.isInteger(teacherId)||teacherId<=0){
      return res.status(400).json({message:'Select a valid teacher'});
    }
    await connection.beginTransaction();
    const [teachers]=await connection.execute('SELECT user_id FROM teachers WHERE id=?',[teacherId]);
    if(!teachers.length){
      await connection.rollback();
      return res.status(404).json({message:'Teacher not found'});
    }
    await connection.execute('DELETE FROM teacher_subject_assignments WHERE teacher_id=?',[teacherId]);
    await connection.execute('DELETE FROM teacher_class_assignments WHERE teacher_id=?',[teacherId]);
    await connection.execute('DELETE FROM teachers WHERE id=?',[teacherId]);
    if(teachers[0].user_id) await connection.execute('UPDATE users SET active=FALSE WHERE id=?',[teachers[0].user_id]);
    await connection.commit();
    res.json({message:'Teacher permanently deleted'});
  } catch(error){await connection.rollback();next(error);} finally{connection.release();}
});

app.get('/api/attendance', authenticate, authorize('admin','teacher'), async (req,res,next)=>{
  try {
    if(!req.query.classId||!req.query.date) return res.status(400).json({message:'classId and date are required'});
    const classId=Number(req.query.classId);
    if(!Number.isInteger(classId)||classId<=0||!validReportDateRange(req.query.date,req.query.date)) return res.status(400).json({message:'Choose a valid class and date'});
    if(req.user.role==='teacher'&&!await teacherMayUseClass(db,req.user.id,classId)) return res.status(403).json({message:'You are not assigned to this class'});
    const [rows]=await db.execute(`SELECT s.id,s.roll_number,s.name,s.father_name,s.guardian_phone,a.status,
      DATE_FORMAT(a.marked_at,'%Y-%m-%d %h:%i %p') marked_at
      FROM students s LEFT JOIN attendance a ON a.student_id=s.id AND a.class_id=s.class_id AND a.attendance_date=?
      WHERE s.class_id=? AND s.status='active' ORDER BY s.roll_number`,[req.query.date,classId]);
    res.json(rows);
  } catch(error){next(error);}
});
app.post('/api/attendance', authenticate, authorize('admin','teacher'), async (req,res,next)=>{
  const body=req.body||{};
  const classId=Number(body.classId);
  const records=Array.isArray(body.records)?body.records:[];
  if(!Number.isInteger(classId)||classId<=0||!validReportDateRange(body.date,body.date)) return res.status(400).json({message:'Choose a valid class and date'});
  if(!records.length||records.length>500) return res.status(400).json({message:'Provide between 1 and 500 attendance records'});
  const allowedStatuses=new Set(['present','absent','leave']);
  const normalizedRecords=records.map(record=>({studentId:Number(record?.student_id),status:record?.status}));
  if(normalizedRecords.some(record=>!Number.isInteger(record.studentId)||record.studentId<=0||!allowedStatuses.has(record.status))) return res.status(400).json({message:'Each record must include a valid student and attendance status'});
  const studentIds=normalizedRecords.map(record=>record.studentId);
  if(new Set(studentIds).size!==studentIds.length) return res.status(400).json({message:'A student can only appear once per attendance submission'});
  const connection=await db.getConnection();
  try {
    await connection.beginTransaction();
    if(req.user.role==='teacher'&&!await teacherMayUseClass(connection,req.user.id,classId)){
      await connection.rollback();
      return res.status(403).json({message:'You are not assigned to this class'});
    }
    const placeholders=studentIds.map(()=>'?').join(',');
    const [students]=await connection.execute(`SELECT id FROM students WHERE class_id=? AND status='active' AND id IN (${placeholders})`,[classId,...studentIds]);
    if(students.length!==studentIds.length){
      await connection.rollback();
      return res.status(400).json({message:'Every student must be active in the selected class'});
    }
    for(const record of normalizedRecords) await connection.execute(`INSERT INTO attendance(student_id,class_id,attendance_date,status,marked_at) VALUES (?,?,?,?,CURRENT_TIMESTAMP)
      ON DUPLICATE KEY UPDATE class_id=VALUES(class_id),status=VALUES(status),marked_at=CURRENT_TIMESTAMP`,[record.studentId,classId,body.date,record.status]);
    const [savedRecords]=await connection.execute(`SELECT student_id,DATE_FORMAT(marked_at,'%Y-%m-%d %h:%i %p') marked_at
      FROM attendance WHERE class_id=? AND attendance_date=? AND student_id IN (${placeholders})`,[classId,body.date,...studentIds]);
    await connection.commit();
    res.json({message:'Attendance saved',records:savedRecords});
  } catch(error){await connection.rollback();next(error);} finally{connection.release();}
});

app.get('/api/assessments', authenticate, authorize('admin','teacher','student'), async (req,res,next)=>{
  try {
    let scopeFilter='';
    const params=[];
    if(req.user.role==='teacher'){
      scopeFilter=`WHERE EXISTS (
        SELECT 1 FROM teachers t
        JOIN teacher_subject_assignments tsa ON tsa.teacher_id=t.id AND tsa.subject_id=a.subject_id
        JOIN subjects s ON s.id=a.subject_id AND s.class_id=a.class_id
        WHERE t.user_id=? AND t.active=TRUE
      )`;
      params.push(req.user.id);
    }else if(req.user.role==='student'){
      const student=await findStudentForUser(db,req.user.id);
      if(!student) return res.status(404).json({message:'Student profile not found'});
      if(!student.class_id) return res.status(400).json({message:'The student is not assigned to a class'});
      scopeFilter=`WHERE a.status='published' AND a.class_id=?`;
      params.push(student.class_id);
    }
    const [rows]=await db.execute(`SELECT a.*,c.name class_name,s.name subject_name,
      (SELECT COUNT(*) FROM students st
       JOIN student_subjects ss ON ss.student_id=st.id AND ss.subject_id=a.subject_id
       WHERE st.class_id=a.class_id AND st.status='active') active_student_count,
      (SELECT COUNT(*) FROM results r
       JOIN students st ON st.id=r.student_id
       JOIN student_subjects ss ON ss.student_id=st.id AND ss.subject_id=a.subject_id
       WHERE r.assessment_id=a.id AND st.class_id=a.class_id AND st.status='active') entered_result_count
      FROM assessments a JOIN classes c ON c.id=a.class_id JOIN subjects s ON s.id=a.subject_id
      ${scopeFilter} ORDER BY a.examination_date DESC,a.id DESC`,params);
    res.json(rows);
  } catch(error){next(error);}
});
app.post('/api/assessments', authenticate, authorize('admin','teacher'), async (req,res,next)=>{
  try {
    const name=typeof req.body.name==='string'?req.body.name.trim():'';
    const classId=Number(req.body.class_id);
    const subjectId=Number(req.body.subject_id);
    const totalMarks=Number(req.body.total_marks);
    if(!name||name.length>150||!Number.isInteger(classId)||classId<=0||!Number.isInteger(subjectId)||subjectId<=0||!Number.isFinite(totalMarks)||totalMarks<=0){
      return res.status(400).json({message:'Enter a valid assessment name, class, subject, and total marks'});
    }
    if(req.user.role==='teacher'&&!await teacherMayUseAssessment(db,req.user.id,classId,subjectId)){
      return res.status(403).json({message:'You can only create tests for your assigned classes and subjects'});
    }
    const [classes]=await db.execute('SELECT id FROM classes WHERE id=? AND active=TRUE',[classId]);
    if(!classes.length) return res.status(400).json({message:'Selected class is unavailable'});
    const [subjects]=await db.execute('SELECT id FROM subjects WHERE id=? AND class_id=? AND active=TRUE',[subjectId,classId]);
    if(!subjects.length) return res.status(400).json({message:'Selected subject is not taught in the selected class'});
    const status=['draft','published'].includes(req.body.status)?req.body.status:'draft';
    const [r]=await db.execute('INSERT INTO assessments(name,class_id,subject_id,total_marks,examination_date,status,created_by) VALUES (?,?,?,?,?,?,?)',[name,classId,subjectId,totalMarks,req.body.examination_date||null,status,req.user.id]);
    res.status(201).json({id:r.insertId,message:'Assessment created'});
  } catch(error){next(error);}
});
app.put('/api/assessments/:id', authenticate, authorize('admin','teacher'), async (req,res,next)=>{
  const connection=await db.getConnection();
  try{
    await connection.beginTransaction();
    const assessmentId=Number(req.params.id);
    const name=typeof req.body.name==='string'?req.body.name.trim():'';
    const classId=Number(req.body.class_id);
    const subjectId=Number(req.body.subject_id);
    const totalMarks=Number(req.body.total_marks);
    if(!Number.isInteger(assessmentId)||assessmentId<=0||!name||name.length>150||!Number.isInteger(classId)||classId<=0||!Number.isInteger(subjectId)||subjectId<=0||!Number.isFinite(totalMarks)||totalMarks<=0){
      await connection.rollback();
      return res.status(400).json({message:'Enter a valid assessment name, class, subject, and total marks'});
    }
    if(req.user.role==='teacher'&&!await teacherMayUseAssessment(connection,req.user.id,classId,subjectId)){
      await connection.rollback();
      return res.status(403).json({message:'You can only edit tests for your assigned classes and subjects'});
    }
    const [subjects]=await connection.execute('SELECT id FROM subjects WHERE id=? AND class_id=? AND active=TRUE',[subjectId,classId]);
    if(!subjects.length){
      await connection.rollback();
      return res.status(400).json({message:'Selected subject is not taught in the selected class'});
    }
    const [existing]=await connection.execute('SELECT id FROM assessments WHERE id=?',[assessmentId]);
    if(!existing.length){
      await connection.rollback();
      return res.status(404).json({message:'Test not found'});
    }
    const [exceeding]=await connection.execute('SELECT id FROM results WHERE assessment_id=? AND obtained_marks>? LIMIT 1',[assessmentId,totalMarks]);
    if(exceeding.length){
      await connection.rollback();
      return res.status(400).json({message:'Total marks cannot be lower than an already saved result'});
    }
    const status=['draft','published'].includes(req.body.status)?req.body.status:'draft';
    await connection.execute('UPDATE assessments SET name=?,class_id=?,subject_id=?,total_marks=?,examination_date=?,status=? WHERE id=?',[name,classId,subjectId,totalMarks,req.body.examination_date||null,status,assessmentId]);
    await connection.commit();
    res.json({message:'Test updated'});
  }catch(error){await connection.rollback();next(error);}finally{connection.release();}
});
app.delete('/api/assessments/:id', authenticate, authorize('admin','teacher'), async (req,res,next)=>{
  const connection=await db.getConnection();
  try{
    await connection.beginTransaction();
    const assessmentId=Number(req.params.id);
    if(!Number.isInteger(assessmentId)||assessmentId<=0){
      await connection.rollback();
      return res.status(400).json({message:'Select a valid test'});
    }
    const [assessments]=await connection.execute('SELECT class_id,subject_id FROM assessments WHERE id=?',[assessmentId]);
    if(!assessments.length){
      await connection.rollback();
      return res.status(404).json({message:'Test not found'});
    }
    if(req.user.role==='teacher'&&!await teacherMayUseAssessment(connection,req.user.id,assessments[0].class_id,assessments[0].subject_id)){
      await connection.rollback();
      return res.status(403).json({message:'You are not assigned to this test'});
    }
    await connection.execute('DELETE FROM results WHERE assessment_id=?',[assessmentId]);
    await connection.execute('DELETE FROM assessments WHERE id=?',[assessmentId]);
    await connection.commit();
    res.json({message:'Test and saved marks permanently deleted'});
  }catch(error){await connection.rollback();next(error);}finally{connection.release();}
});
app.get('/api/results/:assessmentId', authenticate, authorize('admin','teacher'), async (req,res,next)=>{
  try {
    const [assessment]=await db.execute(`SELECT a.*,c.name class_name,s.name subject_name
      FROM assessments a JOIN classes c ON c.id=a.class_id JOIN subjects s ON s.id=a.subject_id
      WHERE a.id=?`,[req.params.assessmentId]);
    if(!assessment.length) return res.status(404).json({message:'Assessment not found'});
    if(req.user.role==='teacher'&&!await teacherMayUseAssessment(db,req.user.id,assessment[0].class_id,assessment[0].subject_id)){
      return res.status(403).json({message:'You are not assigned to this assessment'});
    }
    const [students]=await db.execute(`SELECT s.id,s.roll_number,s.name,s.father_name,s.guardian_phone,r.obtained_marks
      FROM students s LEFT JOIN results r ON r.student_id=s.id AND r.assessment_id=?
      JOIN student_subjects ss ON ss.student_id=s.id AND ss.subject_id=?
      WHERE s.class_id=? AND s.status='active' ORDER BY s.roll_number`,[req.params.assessmentId,assessment[0].subject_id,assessment[0].class_id]);
    res.json({assessment:assessment[0],students});
  } catch(error){next(error);}
});
app.get('/api/results/:assessmentId/pdf', authenticate, authorize('admin','teacher'), async (req,res,next)=>{
  try{
    const assessmentId=Number(req.params.assessmentId);
    if(!Number.isInteger(assessmentId)||assessmentId<=0) return res.status(400).json({message:'Select a valid test'});
    const [assessments]=await db.execute(`SELECT a.id,a.name,a.subject_id,DATE_FORMAT(a.examination_date,'%Y-%m-%d') examination_date,a.total_marks,
      c.id class_id,c.name class_name,c.section,s.name subject_name
      FROM assessments a JOIN classes c ON c.id=a.class_id JOIN subjects s ON s.id=a.subject_id
      WHERE a.id=?`,[assessmentId]);
    if(!assessments.length) return res.status(404).json({message:'Assessment not found'});
    const assessment=assessments[0];
    if(req.user.role==='teacher'&&!await teacherMayUseAssessment(db,req.user.id,assessment.class_id,assessment.subject_id)){
      return res.status(403).json({message:'You are not assigned to this assessment'});
    }
    const [students]=await db.execute(`SELECT s.roll_number,s.name,r.obtained_marks
      FROM students s LEFT JOIN results r ON r.student_id=s.id AND r.assessment_id=?
      JOIN student_subjects ss ON ss.student_id=s.id AND ss.subject_id=?
      WHERE s.class_id=? AND s.status='active' ORDER BY s.roll_number`,[assessmentId,assessment.subject_id,assessment.class_id]);
    const [uploaders]=await db.execute(`SELECT t.name,t.phone,t.email,MAX(r.uploaded_at) latest_upload
      FROM results r
      JOIN teachers t ON t.user_id=r.uploaded_by
      JOIN teacher_subject_assignments tsa ON tsa.teacher_id=t.id AND tsa.subject_id=?
      JOIN subjects s ON s.id=tsa.subject_id AND s.class_id=?
      WHERE r.assessment_id=?
      GROUP BY t.id,t.name,t.phone,t.email
      ORDER BY latest_upload DESC,t.id
      LIMIT 1`,[assessment.subject_id,assessment.class_id,assessmentId]);
    const safeFilePart=value=>String(value).replace(/[<>:"/\\|?*\x00-\x1f]/g,'_').replace(/\s+/g,'_').replace(/_+/g,'_').replace(/^_+|_+$/g,'')||'unknown';
    sendAssessmentResultsPdf(res,{
      assessment,
      students,
      teacher:uploaders[0]||null,
      filename:`${safeFilePart(assessment.class_name)}_${safeFilePart(assessment.subject_name)}_${safeFilePart(assessment.name)}.pdf`
    });
  }catch(error){next(error);}
});
app.post('/api/results', authenticate, authorize('admin','teacher'), async (req,res,next)=>{
  const body=req.body||{};
  const assessmentId=Number(body.assessmentId);
  const results=Array.isArray(body.results)?body.results:[];
  if(!Number.isInteger(assessmentId)||assessmentId<=0) return res.status(400).json({message:'Select a valid test'});
  if(!results.length) return res.status(400).json({message:'Enter marks for at least one student'});
  const normalizedResults=results.map(row=>({studentId:Number(row?.student_id),rawMarks:row?.obtained_marks}));
  if(normalizedResults.some(row=>{
    const marks=row.rawMarks;
    return !Number.isInteger(row.studentId)||row.studentId<=0||marks===null||marks===''||typeof marks==='undefined'||!Number.isFinite(Number(marks))||Number(marks)<0;
  })) return res.status(400).json({message:'Each result must include a valid student and marks of zero or more'});
  const studentIds=normalizedResults.map(row=>row.studentId);
  if(new Set(studentIds).size!==studentIds.length) return res.status(400).json({message:'A student can only appear once per results submission'});
  const connection=await db.getConnection();
  try {
    await connection.beginTransaction();
    const [a]=await connection.execute('SELECT * FROM assessments WHERE id=?',[assessmentId]);
    if(!a.length){await connection.rollback();return res.status(404).json({message:'Assessment not found'});}
    if(req.user.role==='teacher'&&!await teacherMayUseAssessment(connection,req.user.id,a[0].class_id,a[0].subject_id)){
      await connection.rollback();
      return res.status(403).json({message:'You are not assigned to this assessment'});
    }
    if(req.user.role==='teacher'){
      const [[{studentCount}]] = await connection.query(`SELECT COUNT(*) AS studentCount
        FROM students s JOIN student_subjects ss ON ss.student_id=s.id AND ss.subject_id=?
        WHERE s.class_id=? AND s.status='active'`,[a[0].subject_id,a[0].class_id]);
      const [[{enteredCount}]] = await connection.query(`SELECT COUNT(*) AS enteredCount FROM results r
        JOIN students s ON s.id=r.student_id
        JOIN student_subjects ss ON ss.student_id=s.id AND ss.subject_id=?
        WHERE r.assessment_id=? AND s.class_id=? AND s.status='active'`,[a[0].subject_id,assessmentId,a[0].class_id]);
      if(Number(studentCount)>0&&Number(enteredCount)>=Number(studentCount)){
        await connection.rollback();
        return res.status(403).json({message:'All student marks are complete. You can view the results but cannot edit them.'});
      }
    }
    for(const row of normalizedResults){
      const marks=Number(row.rawMarks);
      if(marks>Number(a[0].total_marks)){
        await connection.rollback();
        return res.status(400).json({message:`Marks must not exceed the test total for student ${row.studentId}`});
      }
      const [students]=await connection.execute(`SELECT s.id FROM students s
        JOIN student_subjects ss ON ss.student_id=s.id AND ss.subject_id=?
        WHERE s.id=? AND s.class_id=? AND s.status='active'`,[a[0].subject_id,row.studentId,a[0].class_id]);
      if(!students.length){
        await connection.rollback();
        return res.status(400).json({message:`Student ${row.studentId} is not actively enrolled in this assessment's class and subject`});
      }
      await connection.execute(`INSERT INTO results(assessment_id,student_id,obtained_marks,uploaded_by) VALUES (?,?,?,?) ON DUPLICATE KEY UPDATE obtained_marks=VALUES(obtained_marks),uploaded_by=VALUES(uploaded_by),uploaded_at=CURRENT_TIMESTAMP`,[assessmentId,row.studentId,marks,req.user.id]);
    }
    await connection.execute("UPDATE assessments SET status='published' WHERE id=?",[req.body.assessmentId]);
    await connection.commit(); res.json({message:'Results saved successfully'});
  } catch(error){await connection.rollback();next(error);} finally{connection.release();}
});

const STUDENT_REPORT_FIELDS=[
  {key:'roll',label:'Roll No.',width:1,get:record=>record.roll_number||'—'},
  {key:'registration',label:'Registration No.',width:1.3,get:record=>record.registration_number||'—'},
  {key:'name',label:'Name',width:2.2,get:record=>record.name||'—'},
  {key:'father',label:'Guardian',width:1.9,get:record=>record.father_name||'—'},
  {key:'gender',label:'Gender',width:1,get:record=>record.gender||'—'},
  {key:'class',label:'Class',width:1.6,get:record=>record.class_name||'Not assigned'},
  {key:'subjects',label:'Subjects',width:2.4,get:record=>record.subject_names||'—'},
  {key:'email',label:'Email',width:2.3,get:record=>record.account_email||'—'},
  {key:'guardian_phone',label:'Guardian Phone',width:1.6,get:record=>record.guardian_phone||'—'},
  {key:'student_phone',label:'Student Phone',width:1.6,get:record=>record.student_phone||'—'},
  {key:'admission',label:'Admission Date',width:1.4,get:record=>record.admission_date||'—'},
  {key:'address',label:'Address',width:2.6,get:record=>record.address||'—'},
  {key:'fee',label:'Monthly Fee',width:1.3,get:record=>Number(record.monthly_fee||0).toLocaleString('en-PK')},
  {key:'status',label:'Status',width:1.3,get:record=>Number(record.subject_count)>0?'Active':'Deactivated'}
];

app.get('/api/reports/pdf', authenticate, authorize('admin','teacher','student'), async (req,res,next)=>{
  try{
    const {type,classId,assessmentId,assessmentIds,subjectId,subjectIds,studentIds,fields,status}=req.query;
    const role=req.user.role;
    const allowedTypes=role==='admin'?null
      :role==='teacher'?['class-test','student-test']
      :['student-test'];
    if(allowedTypes&&!allowedTypes.includes(type)) return res.status(403).json({message:'Permission denied'});
    let studentId=req.query.studentId;
    let ownStudent=null;
    if(role==='student'){
      ownStudent=await findStudentForUser(db,req.user.id);
      if(!ownStudent) return res.status(404).json({message:'Student profile not found'});
      studentId=String(ownStudent.id);
    }
    let title='';
    let subtitle='';
    let headers=[];
    let rows=[];
    let filename='';
    let widths=null;
    let headerFields=null;
    let summary=null;
    let footer=false;
    let layout=null;
    const rawSubjectIds=String(subjectIds||'').split(',').filter(Boolean).map(Number);
    const requestedSubjectIds=[...new Set(rawSubjectIds)];
    if(role==='student'&&type==='student-attendance'&&!requestedSubjectIds.length&&ownStudent&&ownStudent.class_id){
      const [ownSubjects]=await db.execute('SELECT id FROM subjects WHERE class_id=? AND active=TRUE',[ownStudent.class_id]);
      requestedSubjectIds.push(...ownSubjects.map(subject=>subject.id));
    }
    if((type==='class-attendance'||type==='student-attendance')&&(!requestedSubjectIds.length||requestedSubjectIds.length>100||rawSubjectIds.some(id=>!Number.isInteger(id)||id<=0))) return res.status(400).json({message:'Select valid subjects'});
    const rawAssessmentIds=String(assessmentIds||assessmentId||'').split(',').filter(Boolean).map(Number);
    const requestedAssessmentIds=[...new Set(rawAssessmentIds)];
    if((type==='class-test'||type==='student-test')&&(requestedAssessmentIds.length>500||rawAssessmentIds.some(id=>!Number.isInteger(id)||id<=0))) return res.status(400).json({message:'Select valid tests'});
    if(type==='class-attendance'){
      const id=Number(classId);
      if(!Number.isInteger(id)||id<=0) return res.status(400).json({message:'Select a class'});
      const [classes]=await db.execute('SELECT name,section FROM classes WHERE id=? AND active=TRUE',[id]);
      if(!classes.length) return res.status(404).json({message:'Class not found'});
      if(role==='teacher'&&!await teacherMayUseClass(db,req.user.id,id)) return res.status(403).json({message:'Permission denied'});
      const [subjects]=await db.execute(`SELECT s.id,s.name FROM subjects s
        WHERE s.class_id=? AND s.active=TRUE AND s.id IN (${requestedSubjectIds.map(()=>'?').join(',')}) ORDER BY s.name`,[id,...requestedSubjectIds]);
      if(subjects.length!==requestedSubjectIds.length) return res.status(400).json({message:'Select subjects assigned to the selected class'});
      const [records]=await db.execute(`SELECT s.roll_number,s.name,COUNT(a.id) marked_days,
        COALESCE(SUM(a.status='present'),0) present_count,
        COALESCE(SUM(a.status='absent'),0) absent_count,
        COALESCE(SUM(a.status='leave'),0) leave_count
        FROM students s LEFT JOIN attendance a ON a.student_id=s.id AND a.class_id=s.class_id
        WHERE s.class_id=? AND s.status='active'
        GROUP BY s.id,s.roll_number,s.name ORDER BY s.roll_number`,[id]);
      title='Class Attendance Report';
      subtitle=`${classes[0].name}${classes[0].section?` - ${classes[0].section}`:''} | Subjects: ${subjects.map(subject=>subject.name).join(', ')} | Attendance is class-wide | Pass mark: 40%`;
      headers=['Roll No.','Student','Present','Absent','Leave','Attendance','Status'];
      widths=[0.85,1.8,0.85,0.85,0.85,1,0.8];
      rows=records.map(record=>{
        if(!record.marked_days) return [record.roll_number,record.name,record.present_count,record.absent_count,record.leave_count,'—','—'];
        const pct=100*Number(record.present_count)/Number(record.marked_days);
        return [record.roll_number,record.name,record.present_count,record.absent_count,record.leave_count,`${pct.toFixed(1)}%`,pct<40?'Fail':'Pass'];
      });
      filename=`class-attendance-${id}.pdf`;
    }else if(type==='student-attendance'){
      const id=Number(studentId);
      if(!Number.isInteger(id)||id<=0) return res.status(400).json({message:'Select a student'});
      const [students]=await db.execute(`SELECT s.name,s.roll_number,s.class_id,c.name class_name FROM students s LEFT JOIN classes c ON c.id=s.class_id WHERE s.id=?`,[id]);
      if(!students.length) return res.status(404).json({message:'Student not found'});
      if(!students[0].class_id) return res.status(400).json({message:'The student is not assigned to a class'});
      if(role==='teacher'&&!await teacherMayUseClass(db,req.user.id,students[0].class_id)) return res.status(403).json({message:'Permission denied'});
      const [subjects]=await db.execute(`SELECT s.id,s.name FROM subjects s
        WHERE s.class_id=? AND s.active=TRUE AND s.id IN (${requestedSubjectIds.map(()=>'?').join(',')}) ORDER BY s.name`,[students[0].class_id,...requestedSubjectIds]);
      if(subjects.length!==requestedSubjectIds.length) return res.status(400).json({message:"Select subjects assigned to the student's class"});
      const [records]=await db.execute(`SELECT DATE_FORMAT(attendance_date,'%Y-%m-%d') attendance_date,status FROM attendance WHERE student_id=? ORDER BY attendance_date`,[id]);
      title='Student Attendance Report';
      subtitle=`${students[0].name} (${students[0].roll_number})${students[0].class_name?` | ${students[0].class_name}`:''} | Subjects: ${subjects.map(subject=>subject.name).join(', ')} | Attendance is class-wide`;
      headers=['Date','Status'];
      rows=records.map(record=>[String(record.attendance_date).slice(0,10),record.status]);
      filename=`student-attendance-${id}.pdf`;
    }else if(type==='class-test'){
      const classNumber=Number(classId);
      const assessmentNumber=requestedAssessmentIds.length===1?requestedAssessmentIds[0]:null;
      if(!Number.isInteger(classNumber)||classNumber<=0) return res.status(400).json({message:'Select a class and a valid test'});
      const subjectNumber=subjectId?Number(subjectId):null;
      if(subjectId&&(!Number.isInteger(subjectNumber)||subjectNumber<=0)) return res.status(400).json({message:'Select a valid subject'});
      let selectedSubjectName='All subjects';
      const [classes]=await db.execute('SELECT name,section FROM classes WHERE id=? AND active=TRUE',[classNumber]);
      if(!classes.length) return res.status(404).json({message:'Class not found'});
      if(role==='teacher'){
        if(!await teacherMayUseClass(db,req.user.id,classNumber)) return res.status(403).json({message:'Permission denied'});
        if(subjectNumber&&!await teacherMayUseAssessment(db,req.user.id,classNumber,subjectNumber)) return res.status(403).json({message:'Permission denied'});
        if(requestedAssessmentIds.length){
          const ownedPlaceholders=requestedAssessmentIds.map(()=>'?').join(',');
          const [owned]=await db.execute(`SELECT a.id FROM assessments a
            JOIN teacher_subject_assignments tsa ON tsa.subject_id=a.subject_id
            JOIN teachers t ON t.id=tsa.teacher_id
            WHERE t.user_id=? AND t.active=TRUE AND a.class_id=? AND a.id IN (${ownedPlaceholders})`,
            [req.user.id,classNumber,...requestedAssessmentIds]);
          if(owned.length!==requestedAssessmentIds.length) return res.status(403).json({message:'Permission denied'});
        }
      }
      if(subjectNumber){
        const [subjects]=await db.execute(`SELECT s.id,s.name FROM subjects s
          WHERE s.class_id=? AND s.id=? AND s.active=TRUE`,[classNumber,subjectNumber]);
        if(!subjects.length) return res.status(400).json({message:'Select a subject assigned to the selected class'});
        selectedSubjectName=subjects[0].name;
      }
      const subjectFilter=subjectNumber?' AND a.subject_id=?':'';
      const formatMark=value=>{
        const num=Number(value);
        return Number.isInteger(num)?String(num):num.toFixed(2).replace(/\.?0+$/,'');
      };
      const passFailStatus=percentage=>percentage<40?'Fail':'Pass';
      title='Class Test Report';
      if(assessmentNumber){
        const assessmentParams=[assessmentNumber,classNumber];
        if(subjectNumber)assessmentParams.push(subjectNumber);
        const [assessments]=await db.execute(`SELECT a.name,a.subject_id,DATE_FORMAT(a.examination_date,'%Y-%m-%d') examination_date,a.total_marks,c.name class_name,c.section,s.name subject_name
          FROM assessments a JOIN classes c ON c.id=a.class_id JOIN subjects s ON s.id=a.subject_id
          WHERE a.id=? AND a.class_id=?${subjectFilter}`,assessmentParams);
        if(!assessments.length) return res.status(404).json({message:'Test not found for the selected class and subject'});
        const assessment=assessments[0];
        const [records]=await db.execute(`SELECT st.roll_number,st.name,r.obtained_marks
          FROM students st LEFT JOIN results r ON r.student_id=st.id AND r.assessment_id=?
          WHERE st.class_id=? AND st.status='active'
          AND EXISTS (SELECT 1 FROM student_subjects ss WHERE ss.student_id=st.id AND ss.subject_id=?)
          ORDER BY st.roll_number,st.name`,[assessmentNumber,classNumber,assessment.subject_id]);
        subtitle=`${assessment.name} | ${assessment.subject_name} | ${assessment.class_name}${assessment.section?` - ${assessment.section}`:''}${assessment.examination_date?` | ${String(assessment.examination_date).slice(0,10)}`:''} | Pass mark: 40%`;
        headers=['Roll No.','Student',assessment.name,'Percentage','Status'];
        widths=[0.85,1.8,1.15,0.95,0.8];
        rows=records.map(record=>{
          if(record.obtained_marks===null) return [record.roll_number,record.name,'—','—','—'];
          const pct=100*Number(record.obtained_marks)/Number(assessment.total_marks);
          return [
            record.roll_number,
            record.name,
            `${formatMark(record.obtained_marks)} / ${formatMark(assessment.total_marks)}`,
            `${pct.toFixed(1)}%`,
            passFailStatus(pct)
          ];
        });
        filename=`class-test-${assessmentNumber}.pdf`;
      }else{
        const testParams=[classNumber];
        if(subjectNumber)testParams.push(subjectNumber);
        const assessmentFilter=requestedAssessmentIds.length?` AND a.id IN (${requestedAssessmentIds.map(()=>'?').join(',')})`:'';
        if(requestedAssessmentIds.length)testParams.push(...requestedAssessmentIds);
        const teacherSubjectFilter=role==='teacher'?' AND EXISTS (SELECT 1 FROM teacher_subject_assignments tsa JOIN teachers t ON t.id=tsa.teacher_id WHERE t.user_id=? AND t.active=TRUE AND tsa.subject_id=a.subject_id)':'';
        if(role==='teacher')testParams.push(req.user.id);
        const [tests]=await db.execute(`SELECT a.id,a.name,a.total_marks,s.name subject_name,DATE_FORMAT(a.examination_date,'%Y-%m-%d') examination_date
          FROM assessments a JOIN subjects s ON s.id=a.subject_id
          WHERE a.class_id=? AND a.status='published'${subjectFilter}${assessmentFilter}${teacherSubjectFilter}
          ORDER BY ${subjectNumber?'a.examination_date ASC,a.id ASC':'s.name ASC,a.examination_date ASC,a.id ASC'}`,testParams);
        const grandTotalMarks=tests.reduce((sum,test)=>sum+Number(test.total_marks||0),0);
        subtitle=`${classes[0].name}${classes[0].section?` - ${classes[0].section}`:''} | Subject: ${selectedSubjectName} | Tests: ${tests.length} | Combined Total: ${formatMark(grandTotalMarks)} | Pass mark: 40%`;
        filename=`class-tests-${classNumber}${subjectNumber?`-subject-${subjectNumber}`:'-all-subjects'}.pdf`;
        if(!tests.length){
          headers=['Roll No.','Student','Total','Percentage','Status'];
          rows=[];
          widths=[0.85,1.8,1.15,0.95,0.8];
        }else{
          const studentParams=[classNumber];
          const studentSubjectFilter=subjectNumber?' AND EXISTS (SELECT 1 FROM student_subjects ss WHERE ss.student_id=st.id AND ss.subject_id=?)':'';
          if(subjectNumber)studentParams.push(subjectNumber);
          const [classStudents]=await db.execute(`SELECT st.id,st.roll_number,st.name
            FROM students st
            WHERE st.class_id=? AND st.status='active'${studentSubjectFilter}
            ORDER BY st.roll_number,st.name`,studentParams);
          const testIds=tests.map(test=>test.id);
          const [resultRows]=await db.execute(`SELECT assessment_id,student_id,obtained_marks
            FROM results WHERE assessment_id IN (${testIds.map(()=>'?').join(',')})`,testIds);
          const marksByStudent=new Map();
          resultRows.forEach(row=>{
            const studentKey=Number(row.student_id);
            if(!marksByStudent.has(studentKey)) marksByStudent.set(studentKey,new Map());
            marksByStudent.get(studentKey).set(Number(row.assessment_id),Number(row.obtained_marks));
          });
          headers=[
            'Roll No.',
            'Student',
            ...tests.map(test=>subjectNumber
              ? test.name
              : `${test.name}\n${test.subject_name}`),
            'Total',
            'Percentage',
            'Status'
          ];
          widths=[0.85,1.8,...tests.map(()=>1),1.15,0.95,0.8];
          rows=classStudents.map(student=>{
            const studentMarks=marksByStudent.get(Number(student.id))||new Map();
            let totalObtained=0;
            let hasAnyMark=false;
            const testCells=tests.map(test=>{
              if(!studentMarks.has(Number(test.id))) return '—';
              const mark=studentMarks.get(Number(test.id));
              totalObtained+=mark;
              hasAnyMark=true;
              return `${formatMark(mark)} / ${formatMark(test.total_marks)}`;
            });
            const pct=hasAnyMark&&grandTotalMarks>0?100*totalObtained/grandTotalMarks:null;
            const totalCell=hasAnyMark?`${formatMark(totalObtained)} / ${formatMark(grandTotalMarks)}`:'—';
            const percentCell=pct!==null?`${pct.toFixed(1)}%`:'—';
            const statusCell=pct!==null?passFailStatus(pct):'—';
            return [student.roll_number,student.name,...testCells,totalCell,percentCell,statusCell];
          });
        }
      }
    }else if(type==='student-test'){
      const id=Number(studentId);
      if(!Number.isInteger(id)||id<=0) return res.status(400).json({message:'Select a student and a valid test'});
      const subjectNumber=subjectId?Number(subjectId):null;
      if(subjectId&&(!Number.isInteger(subjectNumber)||subjectNumber<=0)) return res.status(400).json({message:'Select a valid subject'});
      const [students]=await db.execute(`SELECT s.name,s.roll_number,s.class_id,c.name class_name,c.section FROM students s LEFT JOIN classes c ON c.id=s.class_id WHERE s.id=?`,[id]);
      if(!students.length) return res.status(404).json({message:'Student not found'});
      if(!students[0].class_id) return res.status(400).json({message:'The student is not assigned to a class'});
      if(role==='teacher'){
        if(!await teacherMayUseClass(db,req.user.id,students[0].class_id)) return res.status(403).json({message:'Permission denied'});
        if(subjectNumber&&!await teacherMayUseAssessment(db,req.user.id,students[0].class_id,subjectNumber)) return res.status(403).json({message:'Permission denied'});
        if(requestedAssessmentIds.length){
          const ownedPlaceholders=requestedAssessmentIds.map(()=>'?').join(',');
          const [owned]=await db.execute(`SELECT a.id FROM assessments a
            JOIN teacher_subject_assignments tsa ON tsa.subject_id=a.subject_id
            JOIN teachers t ON t.id=tsa.teacher_id
            WHERE t.user_id=? AND t.active=TRUE AND a.class_id=? AND a.id IN (${ownedPlaceholders})`,
            [req.user.id,students[0].class_id,...requestedAssessmentIds]);
          if(owned.length!==requestedAssessmentIds.length) return res.status(403).json({message:'Permission denied'});
        }
      }
      const formatMark=value=>{
        const num=Number(value);
        return Number.isInteger(num)?String(num):num.toFixed(2).replace(/\.?0+$/,'');
      };
      const passFailStatus=percentage=>percentage<40?'Fail':'Pass';
      const params=[id,students[0].class_id];
      let assessmentFilter='';
      if(requestedAssessmentIds.length){assessmentFilter=` AND a.id IN (${requestedAssessmentIds.map(()=>'?').join(',')})`;params.push(...requestedAssessmentIds);}
      if(subjectNumber){assessmentFilter+=' AND a.subject_id=?';params.push(subjectNumber);}
      const [allRecords]=await db.execute(`SELECT a.name assessment_name,a.total_marks,s.name subject_name,
        DATE_FORMAT(a.examination_date,'%Y-%m-%d') examination_date,r.obtained_marks
        FROM assessments a
        JOIN subjects s ON s.id=a.subject_id
        LEFT JOIN results r ON r.assessment_id=a.id AND r.student_id=?
        WHERE a.class_id=? AND a.status='published'${assessmentFilter}
        ORDER BY a.examination_date ASC,a.id ASC`,params);
      const markedRecords=allRecords.filter(record=>record.obtained_marks!==null&&record.obtained_marks!==undefined);
      const subjectNames=[...new Set(markedRecords.map(record=>record.subject_name))].sort((a,b)=>a.localeCompare(b));
      const subjectSet=new Set(subjectNames);
      const relevantRecords=allRecords.filter(record=>subjectSet.has(record.subject_name));
      const cellMap=new Map();
      markedRecords.forEach(record=>{
        const key=`${record.subject_name}||${record.assessment_name}`;
        const cell=cellMap.get(key)||{obtained:0,total:0};
        cell.obtained+=Number(record.obtained_marks||0);
        cell.total+=Number(record.total_marks||0);
        cellMap.set(key,cell);
      });
      const testNames=[];
      const testFirstDate=new Map();
      relevantRecords.forEach(record=>{
        const date=String(record.examination_date||'9999-12-31');
        if(!testFirstDate.has(record.assessment_name)){
          testNames.push(record.assessment_name);
          testFirstDate.set(record.assessment_name,date);
        }else if(date<testFirstDate.get(record.assessment_name)){
          testFirstDate.set(record.assessment_name,date);
        }
      });
      testNames.sort((a,b)=>testFirstDate.get(a).localeCompare(testFirstDate.get(b))||a.localeCompare(b));
      title='Student Test Report';
      headerFields=[
        {label:'Roll Number',value:students[0].roll_number||'—'},
        {label:'Name',value:students[0].name||'—'},
        {label:'Class',value:students[0].class_name?`${students[0].class_name}${students[0].section?` - ${students[0].section}`:''}`:'Not assigned'}
      ];
      headers=['Test',...subjectNames];
      widths=[1.2,...subjectNames.map(()=>1)];
      const subjectTotals=new Map(subjectNames.map(name=>[name,{obtained:0,total:0,hasMark:false}]));
      const testRows=testNames.map(testName=>[testName,...subjectNames.map(subjectName=>{
        const cell=cellMap.get(`${subjectName}||${testName}`);
        if(!cell) return '—';
        const total=subjectTotals.get(subjectName);
        total.obtained+=cell.obtained;
        total.total+=cell.total;
        total.hasMark=true;
        return `${formatMark(cell.obtained)} / ${formatMark(cell.total)}`;
      })]);
      rows=[...testRows];
      if(subjectNames.length){
        rows.push(['Total',...subjectNames.map(subjectName=>{
          const total=subjectTotals.get(subjectName);
          return total.hasMark?`${formatMark(total.obtained)} / ${formatMark(total.total)}`:'—';
        })]);
        rows.push(['%age',...subjectNames.map(subjectName=>{
          const total=subjectTotals.get(subjectName);
          return total.hasMark&&total.total>0?`${(100*total.obtained/total.total).toFixed(1)}%`:'—';
        })]);
        rows.push(['Status',...subjectNames.map(subjectName=>{
          const total=subjectTotals.get(subjectName);
          if(!total.hasMark||!(total.total>0)) return '—';
          return passFailStatus(100*total.obtained/total.total);
        })]);
      }
      let overallObtained=0;
      let overallTotal=0;
      let overallHasMark=false;
      subjectNames.forEach(subjectName=>{
        const total=subjectTotals.get(subjectName);
        if(total.hasMark){
          overallObtained+=total.obtained;
          overallTotal+=total.total;
          overallHasMark=true;
        }
      });
      const overallPct=overallHasMark&&overallTotal>0?100*overallObtained/overallTotal:null;
      if(relevantRecords.length){
        footer=true;
        if(overallHasMark){
          summary={
            total:`${formatMark(overallObtained)} / ${formatMark(overallTotal)}`,
            percentage:overallPct!==null?`${overallPct.toFixed(1)}%`:'—',
            status:overallPct!==null?passFailStatus(overallPct):'—'
          };
        }
      }
      const safeName=String(students[0].name||'student').trim().replace(/[^A-Za-z0-9]+/g,'-').replace(/^-+|-+$/g,'')||'student';
      const safeRoll=String(students[0].roll_number||'').trim().replace(/[^A-Za-z0-9]+/g,'-').replace(/^-+|-+$/g,'');
      const safeClass=String(students[0].class_name||'').trim().replace(/[^A-Za-z0-9]+/g,'-').replace(/^-+|-+$/g,'');
      filename=`student-test-${safeName}${safeRoll?`-${safeRoll}`:''}${safeClass?`-${safeClass}`:''}.pdf`;
    }else if(type==='class-award'){
      const classNumber=Number(classId);
      const subjectNumber=Number(subjectId);
      if(!Number.isInteger(classNumber)||classNumber<=0) return res.status(400).json({message:'Select a class'});
      if(!Number.isInteger(subjectNumber)||subjectNumber<=0) return res.status(400).json({message:'Select a subject'});
      const [classes]=await db.execute('SELECT name,section FROM classes WHERE id=? AND active=TRUE',[classNumber]);
      if(!classes.length) return res.status(404).json({message:'Class not found'});
      const [subjects]=await db.execute('SELECT id,name FROM subjects WHERE id=? AND class_id=? AND active=TRUE',[subjectNumber,classNumber]);
      if(!subjects.length) return res.status(400).json({message:'Select a subject assigned to the selected class'});
      const [records]=await db.execute(`SELECT st.roll_number,st.name
        FROM students st
        WHERE st.class_id=? AND st.status='active'
        AND EXISTS (SELECT 1 FROM student_subjects ss WHERE ss.student_id=st.id AND ss.subject_id=?)
        ORDER BY st.roll_number,st.id`,[classNumber,subjectNumber]);
      title='Award List';
      subtitle=`${classes[0].name}${classes[0].section?` - ${classes[0].section}`:''} | Subject: ${subjects[0].name} | Students: ${records.length}`;
      headers=['Roll No.','Student','Obtained Marks','Total Marks','Signature'];
      widths=[1,2.4,1.3,1.3,1.8];
      rows=records.map(record=>[record.roll_number,record.name,'','','']);
      layout='portrait';
      filename=`award-list-class-${classNumber}-subject-${subjectNumber}.pdf`;
    }else if(type==='students'){
      const requestedIds=[...new Set(String(studentIds||'').split(',').filter(Boolean).map(Number))];
      if(requestedIds.length>500||requestedIds.some(id=>!Number.isInteger(id)||id<=0)) return res.status(400).json({message:'Select valid students'});
      const classFilterId=classId?Number(classId):null;
      if(classId&&(!Number.isInteger(classFilterId)||classFilterId<=0)) return res.status(400).json({message:'Select a valid class'});
      const statusFilter=String(status||'').trim().toLowerCase();
      if(statusFilter&&!['all','active','inactive'].includes(statusFilter)) return res.status(400).json({message:'Select a valid student status filter'});
      const statusLabel=statusFilter==='active'?'Active':statusFilter==='inactive'?'Deactivated':'All (Active & Deactivated)';
      const requestedFields=String(fields||'').split(',').map(value=>value.trim()).filter(Boolean);
      const selectedFields=requestedFields.length
        ? STUDENT_REPORT_FIELDS.filter(field=>requestedFields.includes(field.key))
        : STUDENT_REPORT_FIELDS;
      if(!selectedFields.length) return res.status(400).json({message:'Select at least one field to include in the PDF'});
      let records=[];
      const studentSelect=`SELECT s.name,s.roll_number,s.registration_number,s.father_name,s.gender,s.address,
            s.guardian_phone,s.student_phone,DATE_FORMAT(s.admission_date,'%Y-%m-%d') admission_date,s.monthly_fee,s.status,
            c.name class_name,u.email account_email,
            (SELECT COUNT(*) FROM student_subjects ss WHERE ss.student_id=s.id) subject_count,
            (SELECT GROUP_CONCAT(sub.name ORDER BY sub.name SEPARATOR ', ')
              FROM student_subjects ss JOIN subjects sub ON sub.id=ss.subject_id
              WHERE ss.student_id=s.id) subject_names
          FROM students s
          LEFT JOIN classes c ON c.id=s.class_id
          LEFT JOIN users u ON u.id=s.user_id`;
      if(requestedIds.length){
        const placeholders=requestedIds.map(()=>'?').join(',');
        [records]=await db.execute(`${studentSelect}
          WHERE s.id IN (${placeholders})
          ORDER BY s.serial_number`,requestedIds);
      }else{
        if(classFilterId){
          const [classRows]=await db.execute('SELECT id FROM classes WHERE id=? AND active=TRUE',[classFilterId]);
          if(!classRows.length) return res.status(404).json({message:'Class not found'});
        }
        const havingClause=statusFilter==='active'?'HAVING subject_count > 0':statusFilter==='inactive'?'HAVING subject_count = 0':'';
        [records]=await db.execute(`${studentSelect}
          ${classFilterId?'WHERE s.class_id=?':''}
          ${havingClause}
          ORDER BY s.serial_number`,classFilterId?[classFilterId]:[]);
      }
      const monthlyTotal=records.reduce((sum,record)=>sum+Number(record.monthly_fee||0),0);
      const filters=[];
      if(requestedIds.length&&records.length!==requestedIds.length) filters.push('Some selected students are no longer available');
      title='Student Information Report';
      subtitle=`Students in view: ${records.length}${statusFilter?` | Status: ${statusLabel}`:''} | Fields included: ${selectedFields.map(field=>field.label).join(', ')} | Monthly fees total: PKR ${monthlyTotal.toLocaleString('en-PK')} | ${requestedIds.length&&!statusFilter?'Generated from the Student Registration page':`Generated from the Report PDF page${classFilterId?' | Class filter applied':' | Classes: all'}`}${filters.length?` | ${filters.join(' | ')}`:''}`;
      headers=selectedFields.map(field=>field.label);
      rows=records.map(record=>selectedFields.map(field=>field.get(record)));
      widths=selectedFields.map(field=>field.width);
      filename=`students-report-${statusFilter&&statusFilter!=='all'?`${statusFilter}-`:''}${records.length}.pdf`;
    }else if(type==='classes'){
      const id=classId?Number(classId):null;
      if(classId&&(!Number.isInteger(id)||id<=0)) return res.status(400).json({message:'Select a valid class'});
      const subjectNumber=subjectId?Number(subjectId):null;
      if(subjectId&&(!Number.isInteger(subjectNumber)||subjectNumber<=0)) return res.status(400).json({message:'Select a valid subject'});
      let selectedSubject=null;
      if(subjectNumber){
        const subjectParams=[subjectNumber];
        const subjectClassFilter=id?' AND class_id=?':'';
        if(id)subjectParams.push(id);
        const [subjectRows]=await db.execute(`SELECT id,name,class_id FROM subjects WHERE id=? AND active=TRUE${subjectClassFilter}`,subjectParams);
        if(!subjectRows.length) return res.status(400).json({message:id?'Select a subject assigned to the selected class':'Subject not found'});
        selectedSubject=subjectRows[0];
      }
      const targetClassId=id||(selectedSubject?Number(selectedSubject.class_id):null);
      const requestedFields=String(fields||'').split(',').map(value=>value.trim()).filter(Boolean);
      const requestedIds=[...new Set(String(studentIds||'').split(',').filter(Boolean).map(Number))];
      if(requestedIds.length>500||requestedIds.some(sid=>!Number.isInteger(sid)||sid<=0)) return res.status(400).json({message:'Select valid students'});
      if(requestedFields.length||requestedIds.length){
        const selectedFields=requestedFields.length
          ? STUDENT_REPORT_FIELDS.filter(field=>requestedFields.includes(field.key))
          : STUDENT_REPORT_FIELDS;
        if(!selectedFields.length) return res.status(400).json({message:'Select at least one field to include in the PDF'});
        let classLabel='All classes';
        if(targetClassId){
          const [classRows]=await db.execute('SELECT name,section FROM classes WHERE id=? AND active=TRUE',[targetClassId]);
          if(!classRows.length) return res.status(404).json({message:'Class not found'});
          classLabel=`${classRows[0].name}${classRows[0].section?` - ${classRows[0].section}`:''}`;
        }
        const whereParts=[];
        const queryParams=[];
        if(targetClassId){whereParts.push('s.class_id=?');queryParams.push(targetClassId);}
        if(selectedSubject){
          whereParts.push('EXISTS (SELECT 1 FROM student_subjects ss_filter WHERE ss_filter.student_id=s.id AND ss_filter.subject_id=?)');
          queryParams.push(selectedSubject.id);
        }
        if(requestedIds.length){
          whereParts.push(`s.id IN (${requestedIds.map(()=>'?').join(',')})`);
          queryParams.push(...requestedIds);
        }
        const studentSelect=`SELECT s.name,s.roll_number,s.registration_number,s.father_name,s.gender,s.address,
              s.guardian_phone,s.student_phone,DATE_FORMAT(s.admission_date,'%Y-%m-%d') admission_date,s.monthly_fee,s.status,
              c.name class_name,u.email account_email,
              (SELECT COUNT(*) FROM student_subjects ss WHERE ss.student_id=s.id) subject_count,
              (SELECT GROUP_CONCAT(sub.name ORDER BY sub.name SEPARATOR ', ')
                FROM student_subjects ss JOIN subjects sub ON sub.id=ss.subject_id
                WHERE ss.student_id=s.id) subject_names
            FROM students s
            LEFT JOIN classes c ON c.id=s.class_id
            LEFT JOIN users u ON u.id=s.user_id`;
        const [records]=await db.execute(`${studentSelect}
          ${whereParts.length?`WHERE ${whereParts.join(' AND ')}`:''}
          ORDER BY s.serial_number`,queryParams);
        const monthlyTotal=records.reduce((sum,record)=>sum+Number(record.monthly_fee||0),0);
        title='Class Information Report';
        subtitle=`Class: ${classLabel} | Subject: ${selectedSubject?selectedSubject.name:'All subjects'} | Students in view: ${records.length} | Fields included: ${selectedFields.map(field=>field.label).join(', ')} | Monthly fees total: PKR ${monthlyTotal.toLocaleString('en-PK')} | Generated from the Report PDF page`;
        headers=selectedFields.map(field=>field.label);
        rows=records.map(record=>selectedFields.map(field=>field.get(record)));
        widths=selectedFields.map(field=>field.width);
        filename=`class-information-${selectedSubject?`subject-${selectedSubject.id}-`:''}${records.length}-student${records.length===1?'':'s'}.pdf`;
      }else{
        const params=[];
        let classFilter='';
        if(targetClassId){classFilter=' AND c.id=?';params.push(targetClassId);}
        const [records]=selectedSubject
          ? await db.execute(`SELECT c.name,c.section,
              (SELECT COUNT(DISTINCT ss.student_id) FROM student_subjects ss JOIN students s ON s.id=ss.student_id WHERE ss.subject_id=? AND s.class_id=c.id) student_count,
              1 subject_count,
              ? subject_names,
              (SELECT COUNT(DISTINCT tsa.teacher_id) FROM teacher_subject_assignments tsa WHERE tsa.subject_id=?) teacher_count
            FROM classes c WHERE c.active=TRUE${classFilter}
            ORDER BY c.name,c.section`,[selectedSubject.id,selectedSubject.name,selectedSubject.id,...params])
          : await db.execute(`SELECT c.name,c.section,
              (SELECT COUNT(*) FROM students s WHERE s.class_id=c.id) student_count,
              (SELECT COUNT(*) FROM subjects sub WHERE sub.class_id=c.id AND sub.active=TRUE) subject_count,
              (SELECT GROUP_CONCAT(sub.name ORDER BY sub.name SEPARATOR ', ') FROM subjects sub WHERE sub.class_id=c.id AND sub.active=TRUE) subject_names,
              (SELECT COUNT(DISTINCT tsa.teacher_id) FROM teacher_subject_assignments tsa JOIN subjects sub ON sub.id=tsa.subject_id WHERE sub.class_id=c.id) teacher_count
            FROM classes c WHERE c.active=TRUE${classFilter}
            ORDER BY c.name,c.section`,params);
        if(targetClassId&&!records.length) return res.status(404).json({message:'Class not found'});
        title='Class Information Report';
        subtitle=`${targetClassId?'Selected class':'All classes'} | Subject: ${selectedSubject?selectedSubject.name:'All subjects'} | Classes in view: ${records.length} | Generated from the Report PDF page`;
        headers=['#','Class','Section','Subjects','Subject Count','Students','Teachers'];
        rows=records.map((record,index)=>[index+1,record.name,record.section||'—',record.subject_names||'—',Number(record.subject_count),Number(record.student_count),Number(record.teacher_count)]);
        filename=`class-information-${selectedSubject?`subject-${selectedSubject.id}-`:''}${records.length}-class${records.length===1?'':'es'}.pdf`;
      }
    }else{
      return res.status(400).json({message:'Select a supported report type'});
    }
    sendPdfReport(res,{title,subtitle,headers,rows,filename,widths,fields:headerFields,summary,footer,layout});
  }catch(error){next(error);}
});

app.get('/api/fees', authenticate, authorize('admin'), async (req,res,next)=>{
  try {
    const requestedMonth=typeof req.query.month==='string'?req.query.month:'';
    const billingMonth=/^\d{4}-(0[1-9]|1[0-2])$/.test(requestedMonth)?requestedMonth:new Date().toISOString().slice(0,7);
    const [rows]=await db.execute(`SELECT s.id,s.name,s.father_name guardian_name,s.guardian_phone,s.roll_number,
      c.name class_name,s.monthly_fee,
      COALESCE(SUM(CASE WHEN p.payment_month=? THEN p.paid_amount ELSE 0 END),0) paid,
      DATE_FORMAT(DATE_ADD(MAX(CASE WHEN p.paid_amount>=s.monthly_fee THEN p.last_payment_date END),INTERVAL 1 MONTH),'%Y-%m-%d') next_due_date
      FROM students s
      LEFT JOIN classes c ON c.id=s.class_id
      LEFT JOIN (
        SELECT student_id,DATE_FORMAT(payment_date,'%Y-%m') payment_month,SUM(amount) paid_amount,MAX(payment_date) last_payment_date
        FROM fee_payments GROUP BY student_id,DATE_FORMAT(payment_date,'%Y-%m')
      ) p ON p.student_id=s.id
      WHERE s.status='active'
      GROUP BY s.id,s.name,s.father_name,s.guardian_phone,s.roll_number,c.name,s.monthly_fee
      ORDER BY s.roll_number`,[billingMonth]);
    res.json(rows.map(r=>({...r,pending:Math.max(0,Number(r.monthly_fee)-Number(r.paid))})));
  } catch(error){next(error);}
});
app.post('/api/fees/payments', authenticate, authorize('admin'), async (req,res,next)=>{
  try {
    const p=req.body;
    const studentId=Number(p.student_id);
    const amount=Number(p.amount);
    if(!Number.isInteger(studentId)||studentId<=0||!Number.isFinite(amount)||amount<=0) return res.status(400).json({message:'Select a student and enter a valid payment amount'});
    const [students]=await db.execute("SELECT id FROM students WHERE id=? AND status='active'",[studentId]);
    if(!students.length) return res.status(400).json({message:'Only active students can receive fee payments'});
    const [r]=await db.execute('INSERT INTO fee_payments(student_id,amount,payment_date,month,payment_method,receipt_number) VALUES (?,?,?,?,?,?)',[studentId,amount,p.payment_date,p.month,p.payment_method,p.receipt_number||`RC-${Date.now()}`]);
    res.status(201).json({id:r.insertId,message:'Payment recorded'});
  } catch(error){next(error);}
});

app.get('/api/expenses', authenticate, authorize('admin'), async (req,res,next)=>{ try { const [rows]=await db.execute('SELECT * FROM expenses ORDER BY expense_date DESC,id DESC'); res.json(rows); } catch(error){next(error);} });
app.post('/api/expenses', authenticate, authorize('admin'), async (req,res,next)=>{ try { const e=req.body; const [r]=await db.execute('INSERT INTO expenses(title,category,amount,expense_date,description,payment_method) VALUES (?,?,?,?,?,?)',[e.title,e.category,e.amount,e.expense_date,e.description,e.payment_method]); res.status(201).json({id:r.insertId,message:'Expense recorded'}); } catch(error){next(error);} });
app.get('/api/income', authenticate, authorize('admin'), async (req,res,next)=>{ try { const [rows]=await db.execute('SELECT * FROM other_income ORDER BY income_date DESC,id DESC'); res.json(rows); } catch(error){next(error);} });
app.post('/api/income', authenticate, authorize('admin'), async (req,res,next)=>{ try { const i=req.body; const [r]=await db.execute('INSERT INTO other_income(title,amount,income_date,source,description) VALUES (?,?,?,?,?)',[i.title,i.amount,i.income_date,i.source,i.description]); res.status(201).json({id:r.insertId,message:'Income recorded'}); } catch(error){next(error);} });

app.get('/api/settings', authenticate, authorize('admin'), async (req,res,next)=>{ try { const [rows]=await db.execute('SELECT setting_key,setting_value FROM system_settings'); res.json(Object.fromEntries(rows.map(r=>[r.setting_key,r.setting_value]))); } catch(error){next(error);} });
app.put('/api/settings', authenticate, authorize('admin'), async (req,res,next)=>{
  const connection=await db.getConnection();
  try { await connection.beginTransaction(); for(const [key,value] of Object.entries(req.body)) await connection.execute('INSERT INTO system_settings(setting_key,setting_value) VALUES (?,?) ON DUPLICATE KEY UPDATE setting_value=VALUES(setting_value)',[key,String(value)]); await connection.commit(); res.json({message:'Settings saved'}); } catch(error){await connection.rollback();next(error);} finally{connection.release();}
});

app.use((error, req, res, next) => {
  console.error(error);
  if (error.code === 'ER_DUP_ENTRY') return res.status(409).json({ message:'Duplicate record or identifier' });
  if (error.message?.startsWith('Invalid marks')) return res.status(400).json({ message:error.message });
  res.status(500).json({ message:'An unexpected server error occurred' });
});

const port=Number(process.env.PORT||5000);
async function migrateClassConstraints() {
  try {
    const [indexes]=await db.execute('SHOW INDEX FROM classes');
    const indexNames=[...new Set(indexes.map(row=>row.Key_name))];
    for(const indexName of indexNames) {
      const indexColumns=indexes.filter(row=>row.Key_name===indexName).sort((a,b)=>a.Seq_in_index-b.Seq_in_index).map(row=>row.Column_name);
      if(indexColumns.length===1&&indexColumns[0]==='name') {
        await db.execute(`ALTER TABLE classes DROP INDEX \`${indexName}\``);
      }
    }
    const compositeExists=indexes.some(row=>row.Key_name==='uq_class_name_section');
    if(!compositeExists) {
      await db.execute('ALTER TABLE classes ADD UNIQUE KEY uq_class_name_section (name, section)');
    }
  } catch(error) {
    if(error.code==='ER_DUP_KEYNAME') return;
    console.error('Class constraint migration failed:', error.message);
  }
}

async function migrateStudentSubjects() {
  await db.execute(`CREATE TABLE IF NOT EXISTS student_subjects (
    student_id INT NOT NULL,
    subject_id INT NOT NULL,
    PRIMARY KEY (student_id, subject_id),
    FOREIGN KEY (student_id) REFERENCES students(id) ON DELETE CASCADE,
    FOREIGN KEY (subject_id) REFERENCES subjects(id) ON DELETE CASCADE
  )`);
}

async function migrateAttendanceMarkedAt() {
  const [columns]=await db.execute("SHOW COLUMNS FROM attendance LIKE 'marked_at'");
  if(!columns.length) await db.execute('ALTER TABLE attendance ADD COLUMN marked_at DATETIME NULL DEFAULT NULL');
}

async function migrateStudentUserAccount() {
  const [columns]=await db.execute("SHOW COLUMNS FROM students LIKE 'user_id'");
  if(!columns.length){
    await db.execute('ALTER TABLE students ADD COLUMN user_id INT NULL');
    await db.execute('ALTER TABLE students ADD UNIQUE KEY uq_students_user_id (user_id)');
    await db.execute('ALTER TABLE students ADD CONSTRAINT fk_students_user FOREIGN KEY (user_id) REFERENCES users(id)');
  }
  await db.execute("INSERT IGNORE INTO roles(name) VALUES ('admin'), ('teacher'), ('student')");
}

Promise.all([migrateClassConstraints(),migrateStudentSubjects(),migrateAttendanceMarkedAt(),migrateStudentUserAccount()]).then(async()=>{
  await migrateClassScopedSubjects(db);
  app.listen(port,()=>console.log(`LMS Rising Star Academy API listening on port ${port}`));
}).catch(error=>{
  console.error('Database migration failed:',error);
  process.exit(1);
});

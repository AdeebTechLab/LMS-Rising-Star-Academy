import { useCallback, useEffect, useRef, useState } from 'react';
import axios from 'axios';
import {
  LayoutDashboard, School, Users, CalendarCheck, BookOpen, ClipboardList,
  GraduationCap, WalletCards, CircleDollarSign, FileBarChart,
  LogOut, Menu, X, Search, Plus, Save, MessageCircle, Download, Mail, ShieldCheck,
  Bell, ChevronRight, TrendingUp, TrendingDown, MoreHorizontal, Eye, EyeOff, Pencil, Trash2, Key, Award
} from 'lucide-react';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import './App.css';

const configuredApiUrl = (import.meta.env.VITE_API_URL || 'http://localhost:5000/api').replace(/\/+$/, '');
const apiBaseUrl = /\/api$/i.test(configuredApiUrl) ? configuredApiUrl : `${configuredApiUrl}/api`;
const api = axios.create({ baseURL: apiBaseUrl });
api.interceptors.request.use(config => {
  const saved = localStorage.getItem('rsa_auth');
  const token = saved ? JSON.parse(saved).token : '';
  if (token) config.headers.Authorization = `Bearer ${token}`;
  else delete config.headers.Authorization;
  return config;
});
api.interceptors.response.use(response=>response,error=>{
  const isLoginRequest=/\/auth\/(login|register)$/.test(error.config?.url||'');
  if(error.response?.status===401&&!isLoginRequest&&localStorage.getItem('rsa_auth')){
    localStorage.removeItem('rsa_auth');
    window.location.reload();
  }
  return Promise.reject(error);
});

function appError(error) {
  if (error.response?.status === 404 && !error.response?.data?.message) {
    return 'API endpoint not found. Check that VITE_API_URL points to your Render API and ends in /api.';
  }
  return error.response?.data?.message || error.message || 'Request failed';
}

function displayUserName(name) {
  return name === 'System Administrator' ? 'Administrator' : name;
}

function resultPdfFileName(assessment) {
  const part=value=>String(value||'').replace(/[<>:"/\\|?*\x00-\x1f]/g,'_').replace(/\s+/g,'_').replace(/_+/g,'_').replace(/^_+|_+$/g,'')||'Unknown';
  return `${part(assessment.class_name)}_${part(assessment.subject_name)}_${part(assessment.name)}.pdf`;
}

function PasswordInput({ label, value, onChange, placeholder, autoComplete, minLength, maxLength, required = true }) {
  const [visible, setVisible] = useState(false);
  return (
    <label>{label}
      <span className="password-input-wrap">
        <input
          type={visible ? 'text' : 'password'}
          value={value}
          onChange={onChange}
          placeholder={placeholder}
          autoComplete={autoComplete}
          required={required}
          minLength={minLength}
          maxLength={maxLength}
        />
        <button
          type="button"
          className="password-toggle"
          onClick={() => setVisible(!visible)}
          aria-label={visible ? 'Hide password' : 'Show password'}
          aria-pressed={visible}
        >
          {visible ? <EyeOff size={18} /> : <Eye size={18} />}
        </button>
      </span>
    </label>
  );
}

function localDateString(date=new Date()) {
  const month=String(date.getMonth()+1).padStart(2,'0');
  const day=String(date.getDate()).padStart(2,'0');
  return `${date.getFullYear()}-${month}-${day}`;
}

function normalizeWhatsAppNumber(phone) {
  const digits=String(phone||'').replace(/\D/g,'');
  if(!digits) return '';
  if(digits.startsWith('00')) return digits.slice(2);
  if(digits.startsWith('92')) return digits;
  if(digits.startsWith('0')) return `92${digits.slice(1)}`;
  if(digits.length===10&&digits.startsWith('3')) return `92${digits}`;
  return digits;
}

function resultWhatsAppButton(student,assessment,enabled=true) {
  const mark=Number(student.obtained_marks);
  const totalMarks=Number(assessment.total_marks);
  if(!enabled||student.obtained_marks===null||student.obtained_marks===''||!Number.isFinite(mark)||mark<0||mark>totalMarks) return '—';
  const phone=normalizeWhatsAppNumber(student.guardian_phone);
  if(!phone) return <span className="no-guardian-phone">No phone</span>;
  const examinationDate=assessment.examination_date?String(assessment.examination_date).slice(0,10):'Not scheduled';
  const message=`Dear parents${student.father_name?` ${student.father_name}`:''}\n${student.roll_number} ${student.name} Obtained ${mark}/${totalMarks}\nMarks in ${assessment.subject_name} ${assessment.name}\nExam Date: ${examinationDate}\nRegards\nRising Star School and Academy`;
  return <a className="whatsapp-reminder" href={`https://wa.me/${phone}?text=${encodeURIComponent(message)}`} target="_blank" rel="noopener noreferrer" aria-label={`WhatsApp results for ${student.name}`}><MessageCircle size={14}/>WhatsApp</a>;
}

function emptyStudentForm() {
  return { serial_number: '', roll_number: '', registration_number: '', name: '', father_name: '', guardian_phone: '', student_phone: '', gender: '', class_id: '', subject_ids: [], admission_date: '', address: '', status: 'active', email: '', password: '' };
}

const STUDENT_PDF_FIELDS=[
  ['roll','Roll No.'],['registration','Registration No.'],['name','Name'],['father','Guardian'],
  ['gender','Gender'],['class','Class'],['subjects','Subjects'],['email','Email'],
  ['guardian_phone','Guardian Phone'],['student_phone','Student Phone'],['admission','Admission Date'],
  ['address','Address'],['fee','Monthly Fee'],['status','Status']
];
const ALL_STUDENT_PDF_FIELDS=STUDENT_PDF_FIELDS.map(([key])=>key);

function App() {
  const [auth, setAuth] = useState(() => {
    const saved = localStorage.getItem('rsa_auth');
    return saved ? JSON.parse(saved) : null;
  });
  const [page, setPage] = useState('Dashboard');
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [teacherCanUploadResults,setTeacherCanUploadResults]=useState(true);
  const [teacherResultsAccessError,setTeacherResultsAccessError]=useState('');
  useEffect(()=>{
    if(auth?.user.role!=='teacher')return;
    let active=true;
    const refreshUploadAccess=async()=>{
      try{
        const {data}=await api.get('/assessments');
        if(active){
          setTeacherCanUploadResults(data.some(item=>Number(item.active_student_count)>0&&Number(item.entered_result_count)<Number(item.active_student_count)));
          setTeacherResultsAccessError('');
        }
      }catch(e){
        if(active){
          setTeacherCanUploadResults(true);
          setTeacherResultsAccessError(appError(e));
        }
      }
    };
    refreshUploadAccess();
    window.addEventListener('teacher-results-updated',refreshUploadAccess);
    return ()=>{
      active=false;
      window.removeEventListener('teacher-results-updated',refreshUploadAccess);
    };
  },[auth?.user.role]);

  if (!auth) return <Login onLogin={value=>{setPage('Dashboard');setAuth(value);}} />;

  const adminItems = [
    ['Dashboard', LayoutDashboard], ['Classes', School], ['Students', Users],
    ['Attendance', CalendarCheck], ['Test', ClipboardList], ['Results', FileBarChart],
    ['Teachers', GraduationCap], ['Fees', WalletCards], ['Expenses', CircleDollarSign],
    ['Report PDF', FileBarChart]
  ];
  const teacherItems = [
    ['Dashboard', LayoutDashboard], ['My Classes', School], ['My Students', Users], ['Upload Results', ClipboardList],
    ['My Results', FileBarChart], ['Report PDF', FileBarChart], ['My Profile', Users]
  ];
  const studentItems = [
    ['Dashboard', LayoutDashboard], ['My Attendance', CalendarCheck], ['My Fees', WalletCards], ['My Results', FileBarChart], ['Report PDF', FileBarChart], ['My Profile', Users]
  ];
  const items = auth.user.role === 'admin' ? adminItems : auth.user.role === 'student' ? studentItems : teacherItems.filter(([label])=>label!=='Upload Results'||teacherCanUploadResults);
  const visiblePage=auth.user.role==='teacher'&&page==='Upload Results'&&!teacherCanUploadResults?'My Results':page;

  const logout = () => {
    localStorage.removeItem('rsa_auth');
    setAuth(null);
  };
  const updateAuthUser=updates=>{
    const updatedAuth={...auth,user:{...auth.user,...updates}};
    localStorage.setItem('rsa_auth',JSON.stringify(updatedAuth));
    setAuth(updatedAuth);
  };

  return (
    <div className="app-shell">
      <aside className={`sidebar ${sidebarOpen ? 'open' : ''}`}>
        <div className="brand">
          <img src="/logo.png" alt="Institution logo" />
          <div><strong>LMS Rising Star Academy</strong><span>School Management</span></div>
          <button className="mobile-close" onClick={() => setSidebarOpen(false)}><X size={18}/></button>
        </div>
        <nav>
          {items.map(([label, Icon]) => (
            <button key={label} className={visiblePage === label ? 'active' : ''} onClick={() => { setPage(label); setSidebarOpen(false); }}>
              <Icon size={19}/><span>{label}</span>
            </button>
          ))}
        </nav>
        <button className="logout" onClick={logout}><LogOut size={19}/><span>Logout</span></button>
      </aside>
      {sidebarOpen && <button className="scrim" aria-label="Close menu" onClick={() => setSidebarOpen(false)} />}
      <main>
        <header className="topbar">
          <button className="menu-button" onClick={() => setSidebarOpen(true)}><Menu size={21}/></button>
          <div className="page-title"><span>{auth.user.role === 'admin' ? 'Admin Panel' : auth.user.role === 'student' ? 'Student Panel' : 'Teacher Panel'}</span><strong>{visiblePage}</strong></div>
          <div className="top-actions">
            <button className="icon-button"><Bell size={18}/><i /></button>
            <div className="user-profile"><div className="avatar">{displayUserName(auth.user.name)?.charAt(0) || 'U'}</div><span>{displayUserName(auth.user.name)}</span></div>
          </div>
        </header>
        <div className={`content${['teacher','student'].includes(auth.user.role)&&visiblePage==='My Profile'?' profile-content':''}`}>
          {auth.user.role==='teacher'&&teacherResultsAccessError&&<div className="alert error" role="alert">{teacherResultsAccessError}</div>}
          {auth.user.role==='student'&&<>
            {visiblePage === 'Dashboard' && <StudentDashboard />}
            {visiblePage === 'My Attendance' && <StudentAttendance />}
            {visiblePage === 'My Fees' && <StudentFees />}
            {visiblePage === 'My Results' && <StudentResults />}
            {visiblePage === 'My Profile' && <StudentProfile user={auth.user} onUserUpdated={updateAuthUser} />}
          </>}
          {auth.user.role!=='student'&&<>
          {visiblePage === 'Dashboard' && <Dashboard role={auth.user.role} onOpenStudents={()=>setPage('My Students')} onOpenUploadResults={()=>setPage('Upload Results')} onOpenMyClasses={()=>setPage('My Classes')} />}
          {visiblePage === 'Classes' && <Classes />}
          {visiblePage === 'Students' && <Students />}
          {visiblePage === 'Attendance' && <Attendance />}
          {visiblePage === 'Test' && <Assessments />}
          {visiblePage === 'Results' && <TeacherResults adminView />}
          {visiblePage === 'Teachers' && <Teachers />}
          {visiblePage === 'Fees' && <Fees />}
          {visiblePage === 'Expenses' && <FinancialManagement />}
          {visiblePage === 'My Classes' && <TeacherClasses />}
          {visiblePage === 'My Students' && auth.user.role==='teacher' && <TeacherStudents />}
          {visiblePage === 'Upload Results' && <TeacherResults />}
          {visiblePage === 'My Results' && <TeacherMyResults role={auth.user.role} />}
          {visiblePage === 'My Profile' && <Profile user={auth.user} onUserUpdated={updateAuthUser} />}
          </>}
          {visiblePage === 'Report PDF' && <FinancialReports role={auth.user.role} />}
        </div>
      </main>
    </div>
  );
}

function emptyRegistration(admissionDate = '') {
  return { name: '', father_name: '', email: '', password: '', confirmPassword: '', gender: '', class_id: '', subject_ids: [], guardian_phone: '', student_phone: '', admission_date: admissionDate, address: '', phone: '' };
}

function Login({ onLogin }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [view, setView] = useState('login');
  const [registerRole, setRegisterRole] = useState('student');
  const [registration, setRegistration] = useState(() => emptyRegistration());
  const [classes, setClasses] = useState([]);
  const [classSubjects, setClassSubjects] = useState([]);
  const [subjectsLoading, setSubjectsLoading] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [loading, setLoading] = useState(false);
  const resetRegistration = () => setRegistration(emptyRegistration());
  const goToSignIn = () => { setView('login'); setError(''); setMessage(''); resetRegistration(); };
  const chooseRole = role => {
    setRegisterRole(role);
    setError('');
    setMessage('');
    setRegistration(emptyRegistration(role === 'student' ? localDateInputValue() : ''));
    setView('register');
  };
  useEffect(() => {
    if (view !== 'register' || registerRole !== 'student') { setClasses([]); return; }
    let active = true;
    api.get('/auth/classes')
      .then(r => { if (active) setClasses(r.data); })
      .catch(() => { if (active) setClasses([]); });
    return () => { active = false; };
  }, [view, registerRole]);
  useEffect(() => {
    if (view !== 'register' || registerRole !== 'student' || !registration.class_id) {
      setClassSubjects([]);
      setSubjectsLoading(false);
      return;
    }
    let active = true;
    setSubjectsLoading(true);
    api.get('/auth/subjects', { params: { classId: registration.class_id } })
      .then(r => { if (active) { setClassSubjects(r.data); setSubjectsLoading(false); } })
      .catch(() => { if (active) { setClassSubjects([]); setSubjectsLoading(false); } });
    return () => { active = false; };
  }, [view, registerRole, registration.class_id]);
  const selectedSubjectIds = registration.subject_ids.map(Number);
  const allSubjectsSelected = classSubjects.length > 0 && classSubjects.every(subject => selectedSubjectIds.includes(Number(subject.id)));
  const toggleSubject = subjectId => setRegistration(current => ({ ...current, subject_ids: current.subject_ids.includes(subjectId) ? current.subject_ids.filter(id => id !== subjectId) : [...current.subject_ids, subjectId] }));
  const toggleAllSubjects = () => setRegistration(current => ({ ...current, subject_ids: allSubjectsSelected ? [] : classSubjects.map(subject => Number(subject.id)) }));
  const submit = async (event) => {
    event.preventDefault();
    setLoading(true); setError('');
    setMessage('');
    try {
      if (view === 'register') {
        if (registration.password !== registration.confirmPassword) {
          setError('Passwords do not match');
          return;
        }
        const payload = {
          role: registerRole,
          name: registration.name,
          email: registration.email,
          password: registration.password,
          father_name: registration.father_name,
          address: registration.address
        };
        if (registerRole === 'student') {
          if (registration.class_id && classSubjects.length > 0 && registration.subject_ids.length === 0) {
            setError('Select at least one subject for your class');
            return;
          }
          Object.assign(payload, {
            gender: registration.gender,
            class_id: registration.class_id,
            subject_ids: registration.subject_ids,
            guardian_phone: registration.guardian_phone,
            student_phone: registration.student_phone,
            admission_date: registration.admission_date
          });
        } else {
          payload.phone = registration.phone;
        }
        await api.post('/auth/register', payload);
        setEmail(registration.email.trim().toLowerCase());
        setPassword('');
        resetRegistration();
        setView('login');
        setMessage('Account created. Sign in with your email.');
        return;
      }
      const { data } = await api.post('/auth/login', { email, password });
      const value = { token: data.token, user: data.user };
      localStorage.setItem('rsa_auth', JSON.stringify(value));
      onLogin(value);
    } catch (e) { setError(appError(e)); }
    finally { setLoading(false); }
  };
  const isRegistering = view === 'register';
  const roleLabel = registerRole === 'student' ? 'Student' : 'Teacher';
  return (
    <div className="login-page">
      <div className="login-brand"><img src="/logo.png" alt="LMS Rising Star Academy logo"/><div><b>LMS Rising Star Academy</b><span>Learn • Lead • Serve</span></div></div>
      <form className="login-card" onSubmit={submit}>
        <div className="login-heading">
          <span>{view === 'login' ? 'Welcome back' : view === 'choose' ? 'Join LMS Rising Star Academy' : `Create ${roleLabel} Account`}</span>
          <h1>{view === 'login' ? 'Sign in to LMS Rising Star Academy' : view === 'choose' ? 'Create Account' : `Create ${roleLabel} Account`}</h1>
          <p>{view === 'login' ? 'Enter your credentials to continue' : view === 'choose' ? 'Choose how you want to join the LMS' : `Create an account to access the LMS as a ${registerRole}`}</p>
        </div>
        {error && <div className="alert error">{error}</div>}
        {message && <div className="alert success">{message}</div>}
        {view === 'choose' && (
          <div className="role-choice">
            <button type="button" className="role-option" disabled={loading} onClick={() => chooseRole('student')}>
              <GraduationCap size={26}/>
              <strong>Student</strong>
              <span>I am a student</span>
            </button>
            <button type="button" className="role-option" disabled={loading} onClick={() => chooseRole('teacher')}>
              <Users size={26}/>
              <strong>Teacher</strong>
              <span>I am a teacher</span>
            </button>
          </div>
        )}
        {isRegistering ? (
          <>
            <label>Full Name<input value={registration.name} onChange={e => setRegistration({ ...registration, name: e.target.value })} placeholder="Enter your full name" autoComplete="name" required maxLength={150} autoFocus /></label>
            <label>Father/Guardian Name<input value={registration.father_name} onChange={e => setRegistration({ ...registration, father_name: e.target.value })} placeholder="Enter father or guardian name" autoComplete="off" maxLength={150} /></label>
            {registerRole === 'student' ? (
              <>
                <label>Gender<select value={registration.gender} onChange={e => setRegistration({ ...registration, gender: e.target.value })} required><option value="">Select gender</option><option>Male</option><option>Female</option></select></label>
                <label>Class<select value={registration.class_id} onChange={e => setRegistration({ ...registration, class_id: e.target.value, subject_ids: [] })} required={classes.length > 0} disabled={!classes.length}><option value="">{classes.length ? 'Select class' : 'No classes available yet'}</option>{classes.map(c => <option key={c.id} value={c.id}>{c.name}{c.section ? ` — ${c.section}` : ''}</option>)}</select></label>
                {registration.class_id ? (
                  <div className="student-class-subjects">
                    <strong>Subjects</strong>
                    {subjectsLoading ? (
                      <p>Loading subjects...</p>
                    ) : classSubjects.length ? (
                      <div className="check-grid">
                        <label><input type="checkbox" checked={allSubjectsSelected} onChange={toggleAllSubjects} />Select all</label>
                        {classSubjects.map(subject => (
                          <label key={subject.id}><input type="checkbox" checked={selectedSubjectIds.includes(Number(subject.id))} onChange={() => toggleSubject(Number(subject.id))} />{subject.name}</label>
                        ))}
                      </div>
                    ) : (
                      <p>No subjects available for this class yet.</p>
                    )}
                  </div>
                ) : null}
                <label>Guardian Phone<input inputMode="numeric" value={registration.guardian_phone} onChange={e => setRegistration({ ...registration, guardian_phone: e.target.value.replace(/\D/g, '') })} placeholder="e.g. 03001234567" maxLength={30} /></label>
                <label>Student Phone<input inputMode="numeric" value={registration.student_phone} onChange={e => setRegistration({ ...registration, student_phone: e.target.value.replace(/\D/g, '') })} placeholder="e.g. 03001234567" maxLength={30} /></label>
                <label>Admission Date<input type="date" value={registration.admission_date} onChange={e => setRegistration({ ...registration, admission_date: e.target.value })} /></label>
              </>
            ) : (
              <label>Phone<input inputMode="numeric" value={registration.phone} onChange={e => setRegistration({ ...registration, phone: e.target.value.replace(/\D/g, '') })} placeholder="e.g. 03001234567" maxLength={30} /></label>
            )}
            <label>Address<input value={registration.address} onChange={e => setRegistration({ ...registration, address: e.target.value })} placeholder="Enter your address" maxLength={500} /></label>
            <label>Email<input type="email" value={registration.email} onChange={e => setRegistration({ ...registration, email: e.target.value })} placeholder="Enter your email" autoComplete="email" required maxLength={150} /></label>
            <PasswordInput label="Password" value={registration.password} onChange={e => setRegistration({ ...registration, password: e.target.value })} placeholder="Enter password" autoComplete="new-password" />
            <PasswordInput label="Confirm Password" value={registration.confirmPassword} onChange={e => setRegistration({ ...registration, confirmPassword: e.target.value })} placeholder="Enter password again" autoComplete="new-password" />
            <div className="register-hint">{registerRole === 'student' ? 'Select your class and the subjects you will study.' : 'Class and subject assignments will be added by the admin after your registration.'}</div>
          </>
        ) : view === 'login' && (
          <>
            <label>Email<input type="email" value={email} onChange={e => setEmail(e.target.value)} placeholder="Enter your email" autoComplete="email" autoFocus required /></label>
            <PasswordInput label="Password" value={password} onChange={e => setPassword(e.target.value)} placeholder="Enter password" autoComplete="current-password" />
          </>
        )}
        {view === 'login' && (
          <button className="primary full" disabled={loading}>{loading ? 'Signing in...' : 'Sign In'}<ChevronRight size={17}/></button>
        )}
        {isRegistering && (
          <button className="primary full" disabled={loading}>{loading ? 'Creating account...' : `Create ${roleLabel} Account`}<ChevronRight size={17}/></button>
        )}
        {/* Create Account button hidden for now — uncomment to restore
        <button type="button" className="secondary full login-switch" disabled={loading} onClick={() => { setView('choose'); setError(''); setMessage(''); }}>
          Create Account
        </button>
        */}
        {view === 'choose' && (
          <button type="button" className="secondary full login-switch" disabled={loading} onClick={goToSignIn}>
            Already have an account? Sign In
          </button>
        )}
        {isRegistering && (
          <button type="button" className="secondary full login-switch" disabled={loading} onClick={goToSignIn}>
            Already have an account? Sign In
          </button>
        )}
      </form>
    </div>
  );
}

function Dashboard({ role, onOpenStudents, onOpenUploadResults, onOpenMyClasses }) {
  const [data, setData] = useState(null);
  useEffect(() => {
    if (role === 'admin') api.get('/dashboard').then(r => setData(r.data)).catch(() => setData(null));
  }, [role]);
  if (role !== 'admin') return <TeacherDashboard onOpenStudents={onOpenStudents} onOpenUploadResults={onOpenUploadResults} onOpenMyClasses={onOpenMyClasses} />;
  if (!data) return <Loading />;
  const cards = [
    ['Total Students', data.students, Users, 'blue'], ['Total Classes', data.classes, School, 'purple'],
    ['Total Teachers', data.teachers, GraduationCap, 'orange'], ['Present Today', data.present_today, CalendarCheck, 'green'],
    ['Absent Today', data.absent_today, Users, 'red'], ['Fee Collected', data.fees_received, WalletCards, 'teal'],
  ];
  const chart = (data.monthlyFees || []).map((item, i) => ({ name:item.month_name, fees:Number(item.total), expenses:Number(data.monthlyExpenses?.[i]?.total || 0) }));
  return (
    <>
      <div className="welcome-row"><div><span>Overview</span><h1>Good morning, Administrator</h1></div></div>
      <div className="stat-grid">
        {cards.map(([title,value,Icon,color]) => <div className="stat-card" key={title}><div className={`stat-icon ${color}`}><Icon size={21}/></div><div><span>{title}</span><strong>{Number(value).toLocaleString()}</strong></div><MoreHorizontal size={18}/></div>)}
      </div>
      <div className="dashboard-grid">
        <section className="panel chart-panel"><div className="panel-head"><div><span>Financial overview</span><h3>Income & expenses</h3></div><select><option>Last 6 months</option></select></div>
          <ResponsiveContainer width="100%" height={260}><BarChart data={chart} barGap={8}><CartesianGrid strokeDasharray="3 3" vertical={false}/><XAxis dataKey="name" axisLine={false} tickLine={false}/><YAxis axisLine={false} tickLine={false}/><Tooltip/><Bar dataKey="fees" fill="#3157d5" radius={[5,5,0,0]}/><Bar dataKey="expenses" fill="#f7a35c" radius={[5,5,0,0]}/></BarChart></ResponsiveContainer>
        </section>
        <section className="panel finance-panel"><div className="panel-head"><div><span>Financial summary</span><h3>Balance</h3></div></div>
          <div className="balance"><span>Available Balance</span><strong>PKR {Number(data.available_balance).toLocaleString()}</strong></div>
          <div className="finance-line"><span><i className="dot green"/><b>Income</b></span><strong>PKR {Number(data.other_income).toLocaleString()}</strong></div>
          <div className="finance-line"><span><i className="dot orange"/><b>Total Expenses</b></span><strong>PKR {Number(data.expenses).toLocaleString()}</strong></div>
        </section>
      </div>
      <section className="panel"><div className="panel-head"><div><span>Latest activity</span><h3>Recent student registrations</h3></div></div>
        <Table headers={['Student','Roll Number','Class','Registered']} rows={(data.recentStudents||[]).map(s=>[s.name,s.roll_number,s.class_name||'—',new Date(s.created_at).toLocaleDateString()])}/>
      </section>
    </>
  );
}

function Loading(){ return <div className="loading"><span/><span/><span/></div>; }

function TeacherDashboard({onOpenStudents,onOpenUploadResults,onOpenMyClasses}){
  const [assignments,setAssignments]=useState(null);
  const [assessments,setAssessments]=useState(null);
  const [error,setError]=useState('');
  useEffect(()=>{
    let active=true;
    Promise.all([
      api.get('/teacher/assignments').then(r=>r.data),
      api.get('/assessments').then(r=>r.data)
    ]).then(([a,b])=>{if(active){setAssignments(a);setAssessments(b);}}).catch(e=>{if(active)setError(appError(e));});
    return ()=>{active=false;};
  },[]);
  if(error) return <><div className="teacher-welcome"><div><span>Welcome back</span><h1>Teacher Dashboard</h1><p>Manage your assigned classes and results.</p></div></div><div className="alert error" role="alert">{error}</div></>;
  if(!assignments||!assessments) return <Loading/>;
  const classes=assignments.classes||[];
  const subjects=assignments.subjects||[];
  const totalStudents=(assignments.students||[]).length;
  const pendingTests=assessments.filter(a=>Number(a.active_student_count)>0&&Number(a.entered_result_count)<Number(a.active_student_count));
  const completedTests=assessments.length-pendingTests.length;
  const cards=[
    ['Assigned classes',classes.length,School,'blue'],
    ['Assigned subjects',subjects.length,BookOpen,'purple'],
    ['My students',totalStudents,Users,'green'],
    ['Total tests',assessments.length,ClipboardList,'orange'],
    ['Results pending',pendingTests.length,CalendarCheck,'red'],
    ['Results completed',completedTests,Award,'teal'],
  ];
  const recentTests=[...assessments].sort((a,b)=>String(b.examination_date||'').localeCompare(String(a.examination_date||''))).slice(0,8);
  return <div className="teacher-dashboard">
    <div className="teacher-welcome"><div><span>Welcome back</span><h1>Teacher Dashboard</h1><p>Manage your assigned classes and results.</p></div></div>
    <div className="stat-grid">
      {cards.map(([title,value,Icon,color])=>{
        const isStudentsCard=title==='My students';
        const isResultsCard=title==='Total tests'||title==='Results pending';
        const isClassesCard=title==='Assigned classes'||title==='Assigned subjects';
        const clickable=isStudentsCard||isResultsCard||isClassesCard;
        const openCard=isStudentsCard?onOpenStudents:isClassesCard?onOpenMyClasses:onOpenUploadResults;
        return <div
          className={`stat-card${clickable?' teacher-clickable':''}`}
          key={title}
          role={clickable?'button':undefined}
          tabIndex={clickable?0:undefined}
          aria-label={clickable?`Open ${isStudentsCard?'My Students':isClassesCard?'My Classes':'Upload Results'}`:undefined}
          onClick={clickable?openCard:undefined}
          onKeyDown={clickable?event=>{if(event.key==='Enter'||event.key===' '){event.preventDefault();openCard();}}:undefined}
        ><div className={`stat-icon ${color}`}><Icon size={21}/></div><div><span>{title}</span><strong>{Number(value).toLocaleString()}</strong></div></div>;
      })}
    </div>
    <div className="dashboard-grid">
      <section className="panel">
        <div className="panel-head"><div><span>My classes</span><h3>Assigned classes</h3></div></div>
        {classes.length?<Table headers={['Class','Section','Students']} rows={classes.map(c=>[<strong key={`name-${c.id}`}>{c.name}</strong>,c.section||'—',Number(c.student_count||0)])}/>:<div className="result-empty">No classes assigned yet.</div>}
      </section>
      <section className="panel">
        <div className="panel-head"><div><span>My subjects</span><h3>Assigned subjects</h3></div></div>
        {subjects.length?<Table headers={['Subject','Class']} rows={subjects.map(s=>[<strong key={`sub-${s.id}`}>{s.name}</strong>,s.classNames||'—'])}/>:<div className="result-empty">No subjects assigned yet.</div>}
      </section>
    </div>
    <section className="panel">
      <div className="panel-head"><div><span>Results entry</span><h3>Recent tests</h3></div></div>
      {recentTests.length?<Table headers={['Test','Class','Subject','Exam date','Total marks','Entry status']} rows={recentTests.map(a=>{
        const total=Number(a.active_student_count||0);
        const entered=Number(a.entered_result_count||0);
        const complete=total>0&&entered>=total;
        return [
          <strong key={`t-${a.id}`}>{a.name}</strong>,
          a.class_name||'—',
          a.subject_name||'—',
          a.examination_date?String(a.examination_date).slice(0,10):'Not scheduled',
          a.total_marks,
          <span key={`st-${a.id}`} className={`result-entry-status ${complete?'entered':'pending'}`}>{complete?'Completed':`${entered}/${total} entered`}</span>
        ];
      })}/>:<div className="result-empty">No tests created yet.</div>}
    </section>
  </div>;
}

function TeacherStudents(){
  const [assignments,setAssignments]=useState(null);
  const [classFilter,setClassFilter]=useState('');
  const [subjectFilter,setSubjectFilter]=useState('');
  const [error,setError]=useState('');
  useEffect(()=>{
    let active=true;
    api.get('/teacher/assignments')
      .then(({data})=>{if(active)setAssignments(data);})
      .catch(e=>{if(active)setError(appError(e));});
    return ()=>{active=false;};
  },[]);
  if(error)return <><PageHeader title="My Students" subtitle="Students in your assigned classes"/><div className="alert error" role="alert">{error}</div></>;
  if(!assignments)return <Loading/>;
  const classes=assignments.classes||[];
  const subjects=assignments.subjects||[];
  const students=assignments.students||[];
  const subjectNameCounts=subjects.reduce((counts,subject)=>{
    counts[subject.name]=(counts[subject.name]||0)+1;
    return counts;
  },{});
  const classSubjects=subjects.filter(subject=>!classFilter||Number(subject.class_id)===Number(classFilter));
  const visibleStudents=students.filter(student=>{
    if(classFilter&&Number(student.class_id)!==Number(classFilter))return false;
    if(subjectFilter&&!(student.subject_ids||[]).some(subjectId=>String(subjectId)===subjectFilter))return false;
    return true;
  });
  return <>
    <PageHeader title="My Students" subtitle={`${visibleStudents.length} of ${students.length} assigned students`}/>
    <section className="result-selection-panel student-selection-panel">
      <div className="result-selection-intro">
        <span>STUDENT FILTERS</span>
        <h2>Find assigned students</h2>
        <p>Filter your roster by class and subject.</p>
      </div>
      <div className="result-selection-fields student-selection-fields">
        <label className="result-selection-field"><span><i>01</i>Class</span>
          <select aria-label="Filter students by class" value={classFilter} onChange={event=>{setClassFilter(event.target.value);setSubjectFilter('');}}>
            <option value="">All assigned classes</option>
            {classes.map(classItem=><option key={classItem.id} value={classItem.id}>{classItem.name}{classItem.section?` - ${classItem.section}`:''}</option>)}
          </select>
        </label>
        <label className="result-selection-field"><span><i>02</i>Subject</span>
          <select aria-label="Filter students by subject" value={subjectFilter} onChange={event=>setSubjectFilter(event.target.value)}>
            <option value="">All assigned subjects</option>
            {classSubjects.map(subject=><option key={subject.id} value={subject.id}>
              {subjectNameCounts[subject.name]>1?`${subject.name} — ${subject.classNames||subject.class_name}`:subject.name}
            </option>)}
          </select>
        </label>
      </div>
      {(classFilter||subjectFilter)&&<div className="student-filter-actions"><button type="button" className="secondary" onClick={()=>{setClassFilter('');setSubjectFilter('');}}>Clear filters</button></div>}
    </section>
    <section className="panel teacher-student-list">
      {visibleStudents.length?<Table headers={['S.No.','Roll No.','Student Name','Father/Guardian Name','Class','Subjects']} rows={visibleStudents.map((student,index)=>[
        index+1,
        student.roll_number||'—',
        <strong key={`student-${student.id}`}>{student.name}</strong>,
        student.father_name||'—',
        `${student.class_name||'—'}${student.section?` - ${student.section}`:''}`,
        student.subject_names||'—'
      ])}/>:<div className="teacher-empty">{students.length?'No students match these filters.':'No students are assigned to your classes.'}</div>}
    </section>
  </>;
}

function Table({headers,rows,actions}) {
  return <div className="table-wrap"><table><thead><tr>{headers.map(h=><th key={h}>{h}</th>)}{actions&&<th>Actions</th>}</tr></thead><tbody>{rows.length ? rows.map((row,i)=><tr key={i}>{row.map((cell,j)=><td key={j}>{cell}</td>)}{actions&&<td>{actions(row,i)}</td>}</tr>) : <tr><td className="empty" colSpan={headers.length+(actions?1:0)}>No records found</td></tr>}</tbody></table></div>;
}

function ProfileInformationGrid({rows}){
  return <dl className="profile-information-grid">
    {rows.map(([field,value])=><div className={`profile-information-item${field.toLowerCase().includes('name')?' profile-information-name':''}`} key={field}>
      <dt>{field}</dt>
      <dd>{value||'—'}</dd>
    </div>)}
  </dl>;
}

function FormModal({title,children,onClose,onSubmit,footer,submitLabel}) {
  return <div className="modal-backdrop"><form className="modal" onSubmit={onSubmit}><div className="modal-head"><h3>{title}</h3><button type="button" onClick={onClose}><X size={18}/></button></div><div className="form-grid">{children}</div><div className="modal-actions">{footer||<><button type="button" className="secondary" onClick={onClose}>Cancel</button><button className="primary"><Save size={16}/>{submitLabel||'Save'}</button></>}</div></form></div>;
}

function ClassSubjectsEditor({classItem,subjects,onRefresh,onError}){
  const [name,setName]=useState('');
  const [busy,setBusy]=useState(false);
  const [editingId,setEditingId]=useState(null);
  const [editName,setEditName]=useState('');
  const classId=Number(classItem.id);
  const classSubjects=subjects.filter(subject=>(subject.classIds||[]).map(Number).includes(classId));
  const assignedIds=classSubjects.map(subject=>Number(subject.id));
  const toggleSubject=async subject=>{
    if(busy)return;
    const current=(subject.classIds||[]).map(Number);
    if(!current.includes(classId))return;
    // Every subject belongs to exactly one class, so removing it here deletes
    // the subject along with its tests and marks permanently.
    if(!window.confirm(`"${subject.name}" belongs only to this class. Remove it and delete the subject permanently? Its tests and marks will also be deleted.`))return;
    setBusy(true);
    try{await api.delete(`/subjects/${subject.id}`);await onRefresh();}
    catch(e){onError(appError(e));}
    finally{setBusy(false);}
  };
  const addSubject=async()=>{
    const value=name.trim();
    if(!value||busy)return;
    if(classSubjects.some(subject=>subject.name.trim().toLowerCase()===value.toLowerCase())){onError(`"${value}" already exists in this class.`);return;}
    setBusy(true);
    try{await api.post('/subjects',{name:value,classIds:[classId]});setName('');await onRefresh();}
    catch(err){onError(appError(err));}
    finally{setBusy(false);}
  };
  const startRename=subject=>{setEditingId(Number(subject.id));setEditName(subject.name);setBusy(false);};
  const cancelRename=()=>{setEditingId(null);setEditName('');};
  const saveRename=async()=>{
    const value=editName.trim();
    const subject=subjects.find(item=>Number(item.id)===Number(editingId));
    if(!value||!subject||busy)return;
    setBusy(true);
    try{await api.put(`/subjects/${subject.id}`,{name:value,classIds:(subject.classIds||[]).map(Number)});cancelRename();await onRefresh();}
    catch(err){onError(appError(err));}
    finally{setBusy(false);}
  };
  const deleteSubject=async subject=>{
    if(busy)return;
    if(!window.confirm(`Permanently delete subject "${subject.name}"? Its tests, marks, and class assignments will also be deleted forever.`))return;
    setBusy(true);
    try{await api.delete(`/subjects/${subject.id}`);cancelRename();await onRefresh();}
    catch(e){onError(appError(e));}
    finally{setBusy(false);}
  };
  return <div className="class-subject-editor">
    <div className="class-subject-add">
      <input value={name} onChange={e=>setName(e.target.value)} onKeyDown={e=>{if(e.key==='Enter'){e.preventDefault();addSubject();}}} maxLength={100} placeholder="Type a subject name, e.g. Mathematics" aria-label="New subject name"/>
      <button className="primary" type="button" onClick={addSubject} disabled={busy||!name.trim()}><Plus size={15}/>Add subject</button>
    </div>
    <div className="class-subject-checks">
      {classSubjects.length?classSubjects.map(subject=>{
        const checked=assignedIds.includes(Number(subject.id));
        if(Number(editingId)===Number(subject.id)) return <div key={subject.id} className="class-subject-rename">
          <input value={editName} onChange={e=>setEditName(e.target.value)} onKeyDown={e=>{if(e.key==='Enter'){e.preventDefault();saveRename();}}} maxLength={100} aria-label="Subject name" autoFocus/>
          <button className="table-action" type="button" onClick={saveRename} disabled={busy||!editName.trim()}>Save</button>
          <button className="table-action" type="button" onClick={cancelRename} disabled={busy}>Cancel</button>
        </div>;
        return <label key={subject.id} className={checked?'selected':''}>
          <input type="checkbox" checked={checked} disabled={busy} onChange={()=>toggleSubject(subject)} aria-label={`${subject.name} in ${classItem.name}`}/>
          <span>{subject.name}</span>
          <span className="class-subject-actions">
            <button type="button" className="mini-action" title="Rename" aria-label={`Rename ${subject.name}`} onClick={e=>{e.preventDefault();e.stopPropagation();startRename(subject);}}><Pencil size={12}/></button>
            <button type="button" className="mini-action danger" title="Delete" aria-label={`Delete ${subject.name}`} onClick={e=>{e.preventDefault();e.stopPropagation();deleteSubject(subject);}}><Trash2 size={12}/></button>
          </span>
        </label>;
      }):<p>No subjects in this class yet. Add the first subject above — each class keeps its own subject list.</p>}
    </div>
    <p className="class-subject-hint">This list shows only this class's subjects. A subject added here belongs to this class only.</p>
  </div>;
}

function Classes(){
  const [rows,setRows]=useState([]);
  const [subjects,setSubjects]=useState([]);
  const [open,setOpen]=useState(false);
  const [editing,setEditing]=useState(null);
  const [form,setForm]=useState({name:'',section:''});
  const [search,setSearch]=useState('');
  const [loading,setLoading]=useState(true);
  const [error,setError]=useState('');
  const [createdClass,setCreatedClass]=useState(null);
  const [manageId,setManageId]=useState(null);
  const [modalError,setModalError]=useState('');
  const load=useCallback(async()=>{
    try{const {data}=await api.get('/classes');setRows(data);setError('');}
    catch(e){setRows([]);setError(appError(e));}
  },[]);
  const loadSubjects=useCallback(async()=>{
    try{const {data}=await api.get('/subjects');setSubjects(data);}
    catch(e){setError(appError(e));}
  },[]);
  const refresh=useCallback(async()=>{
    setLoading(true);
    try{await Promise.all([load(),loadSubjects()]);}
    finally{setLoading(false);}
  },[load,loadSubjects]);
  useEffect(()=>{refresh();},[refresh]);
  const closeForm=()=>{setOpen(false);setEditing(null);setCreatedClass(null);setForm({name:'',section:''});setError('');};
  const openNew=()=>{setEditing(null);setCreatedClass(null);setForm({name:'',section:''});setError('');setOpen(true);};
  const editClass=classItem=>{setEditing(classItem.id);setCreatedClass(null);setForm({name:classItem.name||'',section:classItem.section||''});setError('');setOpen(true);};
  const submit=async e=>{
    e.preventDefault();
    if(createdClass)return;
    const payload={name:form.name.trim(),section:form.section.trim()};
    if(!payload.name)return;
    try{
      if(editing) await api.put(`/classes/${editing}`,payload);
      else{
        const {data}=await api.post('/classes',payload);
        setCreatedClass({id:data.id,name:data.name});
      }
      await refresh();
      if(editing) closeForm();
    }catch(err){setError(appError(err));}
  };
  const nextClassInModal=()=>{setCreatedClass(null);setEditing(null);setForm({name:'',section:''});setError('');};
  const deleteClass=async classItem=>{
    if(!window.confirm(`Permanently delete class "${classItem.name}"${classItem.section?` (${classItem.section})`:''}? Student profiles will be kept, but they will be unassigned from this class.`))return;
    try{await api.delete(`/classes/${classItem.id}`);setError('');await refresh();}
    catch(e){setError(appError(e));}
  };
  const managedClass=rows.find(classItem=>Number(classItem.id)===Number(manageId))||null;
  const editingClass=editing?rows.find(classItem=>Number(classItem.id)===Number(editing))||{id:editing,name:form.name}:null;
  const subjectsFor=classItem=>subjects.filter(subject=>(subject.classIds||[]).map(Number).includes(Number(classItem.id)));
  const filteredRows=rows
    .filter(classItem=>`${classItem.name} ${classItem.section||''}`.toLowerCase().includes(search.trim().toLowerCase()))
    .sort((a,b)=>{
      const nameA=String(a.name||'').trim();
      const nameB=String(b.name||'').trim();
      const yearA=/\byear\b/i.test(nameA);
      const yearB=/\byear\b/i.test(nameB);
      if(yearA!==yearB)return yearA?1:-1;
      const numberA=Number(nameA.match(/^\d+/)?.[0]||0);
      const numberB=Number(nameB.match(/^\d+/)?.[0]||0);
      if(numberA!==numberB)return numberA-numberB;
      return nameA.localeCompare(nameB,undefined,{numeric:true,sensitivity:'base'});
    });
  const totalStudents=rows.reduce((total,classItem)=>total+Number(classItem.student_count||0),0);
  const summaries=[
    {label:'Active classes',value:rows.length,Icon:School,color:'blue'},
    {label:'Active students',value:totalStudents,Icon:Users,color:'green'},
    {label:'Subjects',value:subjects.length,Icon:BookOpen,color:'purple'}
  ];
  const tableRows=filteredRows.map(classItem=>{
    const classSubjects=subjectsFor(classItem);
    return [
      <div className="class-name-cell" key={`name-${classItem.id}`}><strong>{classItem.name}</strong><span>Academic class</span></div>,
      <span className="class-count" key={`students-${classItem.id}`}><Users size={15}/><strong>{Number(classItem.student_count||0)}</strong><span>{Number(classItem.student_count||0)===1?'student':'students'}</span></span>,
      <div className="class-subject-tags" key={`subjects-${classItem.id}`}>{classSubjects.length?classSubjects.map(subject=><span key={subject.id}>{subject.name}</span>):<span className="class-muted">No subjects</span>}</div>,
      <div className="action-buttons class-actions" key={`actions-${classItem.id}`}>
        <button className="table-action" title="Manage subjects" aria-label={`Subjects for ${classItem.name}`} onClick={()=>{setModalError('');setManageId(classItem.id);}}><BookOpen size={14}/>Subjects</button>
        <button className="table-action icon-only" title="Edit" aria-label="Edit class" onClick={()=>editClass(classItem)}><Pencil size={14}/></button>
        <button className="table-action danger icon-only" title="Delete" aria-label="Delete class" onClick={()=>deleteClass(classItem)}><Trash2 size={14}/></button>
      </div>
    ];
  });
  return <>
    <PageHeader title="Classes & Subjects" subtitle="Create a class, add its subjects, then move to the next class" action="Add Class" onAction={openNew}/>
    {error&&!open&&<div className="alert error" role="alert">{error}</div>}
    <div className="stat-grid class-summary">{summaries.map(({label,value,Icon,color})=><div className="stat-card" key={label}><div className={`stat-icon ${color}`}><Icon size={21}/></div><div><span>{label}</span><strong>{value}</strong></div></div>)}</div>
    {open&&<FormModal title={editing?'Edit Class':(createdClass?`Subjects — ${createdClass.name}`:'Add Class')} onClose={closeForm} onSubmit={submit}
      submitLabel={editing?'Save':'Create class'}
      footer={createdClass
        ? <><button type="button" className="secondary" onClick={closeForm}>Done</button><button type="button" className="primary" onClick={nextClassInModal}>Next class<ChevronRight size={16}/></button></>
        : undefined}>
      {error&&<div className="full-field alert error" role="alert">{error}</div>}
      <div className="full-field wizard-steps"><span className={createdClass||editing?'done':'active'}>1. Class</span><ChevronRight size={14}/><span className={createdClass||editing?'active':''}>2. Subjects</span></div>
      <label>Class name<input value={form.name} onChange={e=>setForm({...form,name:e.target.value})} required maxLength={100} placeholder="e.g. Class 10" disabled={!!createdClass}/></label>
      {editing
        ? <>
            <div className="full-field class-form-hint">Save the class name with the Save button — subject changes below save instantly.</div>
            {editingClass&&<div className="full-field"><ClassSubjectsEditor classItem={editingClass} subjects={subjects} onRefresh={refresh} onError={setError}/></div>}
          </>
        : createdClass
          ? <>
              <div className="full-field wizard-summary"><strong>{createdClass.name}</strong><span>created — now add the subjects taught in this class</span></div>
              <div className="full-field"><ClassSubjectsEditor classItem={createdClass} subjects={subjects} onRefresh={refresh} onError={setError}/></div>
            </>
          : <div className="full-field class-form-hint">Type the class name and press “Create class” — you'll add its subjects in the next step.</div>}
    </FormModal>}
    {managedClass&&<div className="modal-backdrop"><section className="modal" role="dialog" aria-modal="true" aria-labelledby="manage-subjects-title">
      <div className="modal-head"><h3 id="manage-subjects-title">Subjects — {managedClass.name}</h3><button type="button" onClick={()=>{setManageId(null);setModalError('');}} aria-label="Close"><X size={18}/></button></div>
      <div className="fee-history-content">
        {modalError&&<div className="alert error" role="alert">{modalError}</div>}
        <ClassSubjectsEditor classItem={managedClass} subjects={subjects} onRefresh={refresh} onError={setModalError}/>
      </div>
      <div className="modal-actions"><button type="button" className="secondary" onClick={()=>{setManageId(null);setModalError('');}}>Close</button></div>
    </section></div>}
    <section className="panel class-list-panel">
      <div className="class-list-head"><div><span>Academic structure</span><h3>Classes and subjects</h3><p>{rows.length} active {rows.length===1?'class':'classes'} in your school</p></div><label className="class-search"><Search size={16}/><input aria-label="Search classes" type="search" placeholder="Search class" value={search} onChange={e=>setSearch(e.target.value)}/></label></div>
      {loading&&!rows.length?<div className="class-empty">Loading classes...</div>:!rows.length?<div className="class-empty">No active classes yet. Create your first class above to start organizing your student roster.</div>:!filteredRows.length?<div className="class-empty">No classes match “{search}”. Try another class name.</div>:<Table headers={['Class','Students','Subjects','Actions']} rows={tableRows}/>}
    </section>
  </>;
}

function Students(){
  const [rows,setRows]=useState([]);
  const [classes,setClasses]=useState([]);
  const [subjects,setSubjects]=useState([]);
  const [open,setOpen]=useState(false);
  const [editing,setEditing]=useState(null);
  const [search,setSearch]=useState('');
  const [statusFilter,setStatusFilter]=useState('');
  const [error,setError]=useState('');
  const [loading,setLoading]=useState(false);
  const [feeStatusStudent,setFeeStatusStudent]=useState(null);
  const [feeStatus,setFeeStatus]=useState(null);
  const [feeStatusLoading,setFeeStatusLoading]=useState(false);
  const [feeStatusError,setFeeStatusError]=useState('');
  const [form,setForm]=useState(emptyStudentForm);
  const load=(searchTerm=search)=>{
    setLoading(true);
    setRows([]);
    setError('');
    return api.get('/students',{params:{search:searchTerm.trim()||undefined}})
      .then(r=>{setRows(r.data);setError('');})
      .catch(e=>{setRows([]);setError(appError(e));})
      .finally(()=>setLoading(false));
  };
  useEffect(()=>{
    load();
    Promise.all([api.get('/classes'),api.get('/subjects')])
      .then(([classResponse,subjectResponse])=>{setClasses(classResponse.data);setSubjects(subjectResponse.data);})
      .catch(e=>setError(appError(e)));
  },[]);
  const openModal=async()=>{
    try{
      const r=await api.post('/students/next-identifiers');
      setForm({...emptyStudentForm(),...r.data,admission_date:localDateInputValue()});
      setEditing(null);setError('');setOpen(true);
    }catch(e){setError(appError(e));}
  };
  const editStudent=student=>{
    setEditing(student.id);setError('');
    setForm({serial_number:student.serial_number||'',roll_number:student.roll_number||'',registration_number:student.registration_number||student.roll_number||'',name:student.name||'',father_name:student.father_name||'',guardian_phone:student.guardian_phone||'',student_phone:student.student_phone||'',gender:student.gender||'',class_id:student.class_id?String(student.class_id):'',subject_ids:(student.subject_ids||[]).map(Number),admission_date:student.admission_date?String(student.admission_date).slice(0,10):'',address:student.address||'',status:student.status||'active',email:student.account_email||'',password:''});
    setOpen(true);
  };
  const closeForm=()=>{setOpen(false);setEditing(null);setError('');};
  const submit=async e=>{
    e.preventDefault();
    const payload={...form,class_id:Number(form.class_id)||null,subject_ids:form.subject_ids.map(Number)};
    try{
      if(editing) await api.put(`/students/${editing}`,payload);
      else await api.post('/students',payload);
      closeForm();
      await load();
    }catch(e){setError(appError(e));}
  };
  const deleteStudent=async student=>{
    if(!window.confirm(`Permanently delete "${student.name}" and all of this student's linked data? This action cannot be undone.`))return;
    try{await api.delete(`/students/${student.id}`);await load();setError('');}
    catch(e){setError(appError(e));}
  };
  const [accountStudent,setAccountStudent]=useState(null);
  const [accountForm,setAccountForm]=useState({email:'',password:''});
  const [accountError,setAccountError]=useState('');
  const [accountSaving,setAccountSaving]=useState(false);
  const openAccountModal=student=>{
    setAccountStudent(student);
    setAccountForm({email:student.account_email||'',password:''});
    setAccountError('');setAccountSaving(false);
  };
  const closeAccountModal=()=>{setAccountStudent(null);setAccountError('');};
  const saveAccount=async e=>{
    e.preventDefault();
    if(accountSaving)return;
    setAccountSaving(true);setAccountError('');
    try{
      await api.post(`/students/${accountStudent.id}/account`,accountForm);
      closeAccountModal();
      await load();
    }catch(requestError){setAccountError(appError(requestError));}
    finally{setAccountSaving(false);}
  };
  const showFeeStatus=async student=>{
    setFeeStatusStudent(student);setFeeStatus(null);setFeeStatusError('');setFeeStatusLoading(true);
    try{const {data}=await api.get(`/students/${student.id}/fee-status`);setFeeStatus(data);}
    catch(e){setFeeStatusError(appError(e));}
    finally{setFeeStatusLoading(false);}
  };
  const hasStudentAssignment=student=>(student.subject_ids||[]).length>0;
  const visibleRows=rows.filter(student=>statusFilter===''||(statusFilter==='active'&&hasStudentAssignment(student))||(statusFilter==='inactive'&&!hasStudentAssignment(student)));
  const totalMonthlyFees=visibleRows.reduce((total,student)=>total+Number(student.monthly_fee||0),0);
  const visibleStatus=statusFilter||'all';
  const assignedSubjects=subjects.filter(subject=>(subject.classIds||[]).map(Number).includes(Number(form.class_id)));
  const selectedSubjectIds=form.subject_ids.map(Number);
  const allSubjectsSelected=assignedSubjects.length>0&&assignedSubjects.every(subject=>selectedSubjectIds.includes(Number(subject.id)));
  const toggleStudentSubject=subjectId=>setForm(current=>({...current,subject_ids:current.subject_ids.includes(subjectId)?current.subject_ids.filter(id=>id!==subjectId):[...current.subject_ids,subjectId]}));
  const toggleAllStudentSubjects=()=>setForm(current=>({...current,subject_ids:allSubjectsSelected?[]:assignedSubjects.map(subject=>Number(subject.id))}));
  const editingStudent=editing?rows.find(row=>Number(row.id)===Number(editing)):null;
  const hasAccount=Boolean(editingStudent?.account_email);
  const studentRows=visibleRows.map(student=>{
    const hasAssignment=hasStudentAssignment(student);
    const statusLabel=hasAssignment?'Active':'Deactivated';
    const studentSubjects=subjects.filter(subject=>(student.subject_ids||[]).map(Number).includes(Number(subject.id)));
    return [
      <div className="student-name-cell" key={`name-${student.id}`}><span>{student.name?.charAt(0)?.toUpperCase()||'S'}</span><div><strong>{student.name}</strong><small>Roll {student.roll_number||'—'} · Portal {student.account_email?'on':'off'}</small></div></div>,
      <span className="student-class-tag" key={`class-${student.id}`}>{student.class_name||'Not assigned'}</span>,
      studentSubjects.length?<div className="student-subject-tags" key={`subjects-${student.id}`}>{studentSubjects.slice(0,2).map(subject=><span key={subject.id}>{subject.name}</span>)}{studentSubjects.length>2&&<span className="student-subjects-more" title={studentSubjects.slice(2).map(subject=>subject.name).join(', ')}>+{studentSubjects.length-2}</span>}</div>:<span className="student-subjects-empty" key={`subjects-${student.id}`}>No subjects selected</span>,
      <div className="student-contact-cell" key={`contact-${student.id}`}><span><small>Guardian</small>{student.guardian_phone||'—'}</span><span><small>Student</small>{student.student_phone||'—'}</span></div>,
      <span className={`student-status ${hasAssignment?'active':'deactivated'}`} key={`status-${student.id}`}>{statusLabel}</span>,
      <div className="action-buttons student-actions" key={`actions-${student.id}`}>
        <button className="table-action icon-only" title="Portal login account" aria-label={`Portal login for ${student.name}`} onClick={()=>openAccountModal(student)}><Key size={14}/></button>
        <button className="table-action icon-only" title="Fee status" aria-label={`Fee status for ${student.name}`} onClick={()=>showFeeStatus(student)}><WalletCards size={14}/></button>
        <button className="table-action icon-only" title="Edit" aria-label={`Edit ${student.name}`} onClick={()=>editStudent(student)}><Pencil size={14}/></button>
        <button className="table-action danger icon-only" title="Delete permanently" aria-label={`Delete ${student.name} permanently`} onClick={()=>deleteStudent(student)}><Trash2 size={14}/></button>
      </div>
    ];
  });
  return <>
    <PageHeader title="Student Registration" subtitle="Manage student profiles, contacts, fees, and enrollment status" action="Register Student" onAction={openModal}/>
    {error&&!open&&<div className="alert error" role="alert">{error}</div>}
    <div className="student-overview">
      <div><span>Students in view</span><strong>{visibleRows.length}</strong><small>{visibleStatus==='all'?'All statuses':statusFilter==='active'?'Assigned (Active) students':'Not assigned (Deactivated) students'}</small></div>
      <div><span>Monthly fees in view</span><strong>PKR {totalMonthlyFees.toLocaleString()}</strong><small>Total from the records currently shown</small></div>
    </div>
    <form className="student-toolbar" onSubmit={e=>{e.preventDefault();load(search);}}>
      <label className="student-search"><Search size={17}/><input type="search" aria-label="Search students" value={search} onChange={e=>setSearch(e.target.value)} placeholder="Name, roll, guardian, phone, or class"/></label>
      <label className="student-status-filter"><span>Status</span><select aria-label="Filter students by status" value={statusFilter} onChange={e=>setStatusFilter(e.target.value)}><option value="">All statuses</option><option value="active">Assigned (Active)</option><option value="inactive">Not assigned (Deactivated)</option></select></label>
      <button className="primary student-search-button" type="submit" disabled={loading}><Search size={15}/>{loading?'Searching...':'Search'}</button>
      {(search||statusFilter!=='')&&<button className="secondary" type="button" disabled={loading} onClick={()=>{setSearch('');setStatusFilter('');load('');}}>Reset</button>}
    </form>
    {feeStatusStudent&&<FeeStatusModal student={feeStatusStudent} data={feeStatus} loading={feeStatusLoading} error={feeStatusError} onClose={()=>{setFeeStatusStudent(null);setFeeStatus(null);setFeeStatusError('');}}/>}
    {accountStudent&&<div className="modal-backdrop"><form className="modal" onSubmit={saveAccount}>
      <div className="modal-head"><h3>Portal Login — {accountStudent.name}</h3><button type="button" onClick={closeAccountModal}><X size={18}/></button></div>
      <div className="form-grid">
        {accountError&&<div className="full-field alert error" role="alert">{accountError}</div>}
        <div className="full-field student-account-section">
          <strong>{accountStudent.account_email?'Account active':'No portal account yet'}</strong>
          <p>{accountStudent.account_email
            ? `Sign in with ${accountStudent.account_email}.`
            : 'Enter an email and password to create the student portal login.'}</p>
        </div>
        <label>Email<input type="email" value={accountForm.email} onChange={e=>setAccountForm({...accountForm,email:e.target.value})} required={!accountStudent.account_email} maxLength={150} placeholder="student@example.com" autoComplete="off"/></label>
        <label>Password<input type="password" value={accountForm.password} onChange={e=>setAccountForm({...accountForm,password:e.target.value})} required placeholder="Enter password" autoComplete="new-password"/></label>
      </div>
      <div className="modal-actions">
        <button type="button" className="secondary" onClick={closeAccountModal} disabled={accountSaving}>Cancel</button>
        <button className="primary" disabled={accountSaving}>{accountSaving?'Saving...':'Save'}</button>
      </div>
    </form></div>}
    {open&&<FormModal title={editing?'Edit Student':'Register Student'} onClose={closeForm} onSubmit={submit}>
      {error&&<div className="full-field alert error" role="alert">{error}</div>}
      <label>Roll Number<input value={form.roll_number} onChange={e=>setForm({...form,roll_number:e.target.value})}/></label>
      <label>Student Name<input value={form.name} onChange={e=>setForm({...form,name:e.target.value})} required/></label>
      <label>Father/Guardian Name<input value={form.father_name} onChange={e=>setForm({...form,father_name:e.target.value})}/></label>
      <label>Guardian Phone<input inputMode="numeric" value={form.guardian_phone} onChange={e=>setForm({...form,guardian_phone:e.target.value.replace(/\D/g,'')})} placeholder="e.g. 03001234567" maxLength={30}/></label>
      <label>Student Phone<input inputMode="numeric" value={form.student_phone} onChange={e=>setForm({...form,student_phone:e.target.value.replace(/\D/g,'')})} maxLength={30}/></label>
      <label>Gender<select value={form.gender} onChange={e=>setForm({...form,gender:e.target.value})}><option value="">Select</option><option>Male</option><option>Female</option></select></label>
      <label>Class<select value={form.class_id} onChange={e=>setForm({...form,class_id:e.target.value,subject_ids:[]})} required><option value="">Select class</option>{classes.map(c=><option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
      {form.class_id&&<div className="full-field student-class-subjects"><strong>Subjects</strong>{assignedSubjects.length?<div className="check-grid">
        <label><input type="checkbox" checked={allSubjectsSelected} onChange={toggleAllStudentSubjects}/>Select all</label>
        {assignedSubjects.map(subject=><label key={subject.id}><input type="checkbox" checked={selectedSubjectIds.includes(Number(subject.id))} onChange={()=>toggleStudentSubject(Number(subject.id))}/>{subject.name}</label>)}
      </div>:<p>No subjects assigned to this class.</p>}</div>}
      <label>Status<select value={form.status} onChange={e=>setForm({...form,status:e.target.value})}><option value="active">Active</option><option value="inactive">Inactive</option><option value="completed">Completed</option></select></label>
      <label>Admission Date<input type="date" value={form.admission_date} onChange={e=>setForm({...form,admission_date:e.target.value})}/></label>
      <label className="full-field">Address<input value={form.address} onChange={e=>setForm({...form,address:e.target.value})}/></label>
      <div className="full-field student-account-section">
        <strong>Portal Login</strong>
        <p>{hasAccount
          ? `Sign in with ${editingStudent.account_email}. Leave password blank to keep it unchanged.`
          : 'Email and password create the student portal sign-in (attendance and results).'}</p>
      </div>
      <label>Email<input type="email" value={form.email} onChange={e=>setForm({...form,email:e.target.value})} required={!hasAccount} maxLength={150} placeholder="student@example.com" autoComplete="off"/></label>
      <label>{hasAccount?'New Password (optional)':'Portal Password'}<input type="password" value={form.password} onChange={e=>setForm({...form,password:e.target.value})} required={!hasAccount} placeholder={hasAccount?'Leave blank to keep current':'Enter password'} autoComplete="new-password"/></label>
    </FormModal>}
    <section className="panel student-directory">
      <div className="student-directory-head"><div><span>Student directory</span><h3>Enrolled students</h3></div><span>{rows.length} record{rows.length===1?'':'s'}{loading?' · Updating':''}</span></div>
      {loading&&!rows.length?<div className="student-empty">Loading student records...</div>:error&&!rows.length?<div className="student-empty">Student records could not be loaded.</div>:!rows.length?<div className="student-empty">No students match the current filters. Adjust the search or register a student.</div>:<Table headers={['Student','Class','Subjects','Contact numbers','Status','Actions']} rows={studentRows}/>}
    </section>
  </>;
}

function FeeStatusModal({student,data,loading,error,onClose}){
  return <div className="modal-backdrop"><section className="modal" role="dialog" aria-modal="true" aria-labelledby="fee-status-title">
    <div className="modal-head"><h3 id="fee-status-title">Fee Status — {student.name}</h3><button type="button" onClick={onClose}><X size={18}/></button></div>
    <div className="fee-history-content">
      {error&&<div className="alert error">{error}</div>}
      {loading?<div className="fee-history-loading">Loading payment history...</div>:data&&<>
        <div className="fee-history-summary"><div><span>Payments made</span><strong>{data.paymentCount}</strong></div><div><span>Total paid</span><strong>PKR {Number(data.totalPaid).toLocaleString()}</strong></div></div>
        <Table headers={['Payment Date','Month','Amount','Method']} rows={data.payments.map(payment=>[String(payment.payment_date).slice(0,10),payment.month||'—',`PKR ${Number(payment.amount).toLocaleString()}`,payment.payment_method||'—'])}/>
      </>}
    </div>
    <div className="modal-actions"><button type="button" className="secondary" onClick={onClose}>Close</button></div>
  </section></div>;
}

function localDateInputValue(){
  const today=new Date();
  return `${today.getFullYear()}-${String(today.getMonth()+1).padStart(2,'0')}-${String(today.getDate()).padStart(2,'0')}`;
}

function Attendance(){
  const [classes,setClasses]=useState([]); const [classId,setClassId]=useState(''); const [date,setDate]=useState(localDateInputValue); const [rows,setRows]=useState([]); const [saveStates,setSaveStates]=useState({}); const [error,setError]=useState(''); const [loading,setLoading]=useState(false); const [search,setSearch]=useState('');
  useEffect(()=>{api.get('/classes').then(r=>setClasses(r.data)).catch(e=>setError(appError(e)));},[]);
  const load=useCallback(async signal=>{if(!classId){setRows([]);setLoading(false);return;}setLoading(true);try{const {data}=await api.get('/attendance',{params:{classId,date},signal});if(!signal.aborted){setRows(data.map(x=>({...x,status:x.status||''})));setError('');}}catch(e){if(!axios.isCancel(e)){setRows([]);setError(appError(e));}}finally{if(!signal.aborted)setLoading(false);}},[classId,date]);
  useEffect(()=>{const controller=new AbortController();load(controller.signal);return()=>controller.abort();},[load]);
  const anySaving=Object.values(saveStates).some(state=>state==='saving');
  const changeClass=value=>{setRows([]);setSaveStates({});setError('');setLoading(Boolean(value));setClassId(value);};
  const changeDate=value=>{setRows([]);setSaveStates({});setError('');setLoading(Boolean(classId));setDate(value);};
  const markStatus=async(student,status)=>{
    const previousStatus=student.status;
    const previousSaveState=saveStates[student.id];
    setRows(current=>current.map(row=>row.id===student.id?{...row,status}:row));
    setSaveStates(current=>({...current,[student.id]:'saving'}));
    setError('');
    try{
      const {data}=await api.post('/attendance',{classId,date,records:[{student_id:student.id,status}]});
      const savedRecord=data.records?.find(record=>Number(record.student_id)===Number(student.id));
      if(savedRecord?.marked_at){
        setRows(current=>current.map(row=>row.id===student.id?{...row,marked_at:savedRecord.marked_at}:row));
      }else{
        setError('Attendance was saved, but its marking time was not returned.');
      }
      setSaveStates(current=>({...current,[student.id]:'saved'}));
      window.setTimeout(()=>setSaveStates(current=>{
        if(current[student.id]!=='saved')return current;
        const next={...current};
        delete next[student.id];
        return next;
      }),2500);
    }catch(requestError){
      setRows(current=>current.map(row=>row.id===student.id?{...row,status:previousStatus}:row));
      setSaveStates(current=>{
        const next={...current};
        if(previousSaveState)next[student.id]=previousSaveState;
        else delete next[student.id];
        return next;
      });
      setError(appError(requestError));
    }
  };
  const selectedClass=classes.find(c=>String(c.id)===String(classId));
  const totals=rows.reduce((counts,row)=>({...counts,[row.status||'unmarked']:counts[row.status||'unmarked']+1}),{present:0,absent:0,leave:0,unmarked:0});
  const filteredRows=rows.filter(row=>`${row.roll_number} ${row.name}`.toLowerCase().includes(search.trim().toLowerCase()));
  const attendanceRows=filteredRows.map(r=>{
    const phone=normalizeWhatsAppNumber(r.guardian_phone);
    const statusLabel={present:'Present',absent:'Absent',leave:'Leave'}[r.status];
    const rowSaveState=saveStates[r.id];
    const text=r.status==='present'
      ?`AOA\nDear Parents${r.father_name?` ${r.father_name}`:''}\n${r.roll_number} ${r.name} is present on ${date} in Rising Star School and Academy`
      :statusLabel
        ?`Assalam-o-Alaikum ${r.father_name||'Guardian'}, attendance for ${r.name} (Roll ${r.roll_number}) was marked ${statusLabel} on ${date} at ${r.marked_at||'a time that was not recorded'}. - LMS Rising Star Academy`
        :`Assalam-o-Alaikum ${r.father_name||'Guardian'}, attendance for ${r.name} (Roll ${r.roll_number}) on ${date} has not been marked yet. - LMS Rising Star Academy`;
    const whatsappUrl=phone?`https://wa.me/${phone}?text=${encodeURIComponent(text)}`:'';
    const whatsappButton=whatsappUrl
      ? <a className="whatsapp-reminder attendance-whatsapp" href={whatsappUrl} target="_blank" rel="noopener noreferrer" aria-label={`WhatsApp attendance report for ${r.name}`}><MessageCircle size={14}/>WhatsApp</a>
      : <button type="button" className="whatsapp-reminder attendance-whatsapp" onClick={()=>setError(`Guardian phone number is missing for ${r.name}`)} title="Guardian phone number missing"><MessageCircle size={14}/>WhatsApp</button>;
    return [r.roll_number,<div className="attendance-student"><span>{r.name?.charAt(0)?.toUpperCase()||'S'}</span><strong>{r.name}</strong></div>,r.father_name||'—',<div className="status-options">{['present','absent','leave'].map(s=><button type="button" key={s} className={r.status===s?`status ${s}`:'status'} aria-label={`Mark ${s}`} title={s[0].toUpperCase()+s.slice(1)} aria-pressed={r.status===s} disabled={rowSaveState==='saving'} onClick={()=>markStatus(r,s)}>{s[0].toUpperCase()}</button>)}{rowSaveState&&<span className={`attendance-save-state ${rowSaveState}`} role="status" aria-live="polite">{rowSaveState==='saving'?'Saving...':'Saved'}</span>}</div>,whatsappButton];
  });
  return <>
    <PageHeader title="Daily Attendance" subtitle="Record class attendance and share updates with guardians"/>
    <div className="attendance-toolbar">
      <label><span>Class</span><select aria-label="Select class" value={classId} disabled={anySaving} onChange={e=>changeClass(e.target.value)}><option value="">Select class</option>{classes.map(c=><option key={c.id} value={c.id}>{c.name}{c.section?` - ${c.section}`:''}</option>)}</select></label>
      <label><span>Attendance date</span><input aria-label="Attendance date" type="date" value={date} disabled={anySaving} onChange={e=>changeDate(e.target.value)}/></label>
      <div className="attendance-save-note"><Save size={15}/><span>Status saves automatically when selected</span></div>
    </div>
    {error&&<div className="alert error" role="alert">{error}</div>}
    <div className="attendance-summary">
      {[['Total students',rows.length,'total'],['Present',totals.present,'present'],['Absent',totals.absent,'absent'],['Leave',totals.leave,'leave'],['Not marked',totals.unmarked,'unmarked']].map(([label,value,tone])=><div className={`attendance-stat ${tone}`} key={tone}><span>{label}</span><strong>{value}</strong></div>)}
    </div>
    <section className="panel attendance-panel">
      <div className="attendance-table-head">
        <div><span>Class roster</span><h3>{selectedClass?`${selectedClass.name}${selectedClass.section?` - ${selectedClass.section}`:''}`:'Attendance records'}</h3></div>
        <div className="attendance-roster-tools"><span>{filteredRows.length} of {rows.length} students</span><div className="attendance-search"><Search size={16}/><input aria-label="Search students" placeholder="Search name or roll" value={search} onChange={e=>setSearch(e.target.value)}/></div></div>
      </div>
      <div className="attendance-legend"><span>Choose a status to save attendance</span><div><span><b>P</b> Present</span><span><b>A</b> Absent</span><span><b>L</b> Leave</span></div></div>
      {loading?<div className="attendance-empty">Loading class attendance...</div>:!classId?<div className="attendance-empty">Select a class and date to view the student roster.</div>:!rows.length?<div className="attendance-empty">No active students found in this class.</div>:!filteredRows.length?<div className="attendance-empty">No students match this search.</div>:<Table headers={['Roll','Student','Guardian Name','Status','WhatsApp Report']} rows={attendanceRows}/>}
    </section>
  </>;
}

function Assessments({teacherView=false}){
  const [rows,setRows]=useState([]);
  const [classes,setClasses]=useState([]);
  const [subjects,setSubjects]=useState([]);
  const [open,setOpen]=useState(false);
  const [editing,setEditing]=useState(null);
  const [error,setError]=useState('');
  const [loading,setLoading]=useState(true);
  const [search,setSearch]=useState('');
  const [classFilter,setClassFilter]=useState('');
  const [subjectFilter,setSubjectFilter]=useState('');
  const [form,setForm]=useState({name:'',class_id:'',subject_id:'',total_marks:'',examination_date:'',status:'draft'});
  const load=useCallback(async()=>{
    setLoading(true);
    try{const {data}=await api.get('/assessments');setRows(data);setError('');}
    catch(e){setRows([]);setError(appError(e));}
    finally{setLoading(false);}
  },[]);
  useEffect(()=>{
    load();
    const loadOptions=async()=>{
      try{
        if(teacherView){
          const {data}=await api.get('/teacher/assignments');
          setClasses(data.classes);setSubjects(data.subjects);
        }else{
          const [classResponse,subjectResponse]=await Promise.all([api.get('/classes'),api.get('/subjects')]);
          setClasses(classResponse.data);setSubjects(subjectResponse.data);
        }
      }catch(e){setError(appError(e));}
    };
    loadOptions();
  },[load,teacherView]);
  const closeForm=()=>{setOpen(false);setEditing(null);setError('');setForm({name:'',class_id:'',subject_id:'',total_marks:'',examination_date:'',status:'draft'});};
  const submit=async e=>{
    e.preventDefault();
    try{
      const payload={...form,name:form.name.trim(),class_id:Number(form.class_id),subject_id:Number(form.subject_id),total_marks:Number(form.total_marks)};
      if(editing) await api.put(`/assessments/${editing}`,payload);
      else await api.post('/assessments',payload);
      closeForm();setSearch('');setClassFilter('');setSubjectFilter('');
      await load();
    }catch(e){setError(appError(e));}
  };
  const availableSubjects=form.class_id?subjects.filter(subject=>(subject.classIds||[]).map(Number).includes(Number(form.class_id))):[];
  const openForm=()=>{setEditing(null);setError('');setForm({name:'',class_id:'',subject_id:'',total_marks:'',examination_date:'',status:'draft'});setOpen(true);};
  const editTest=row=>{
    setEditing(row.id);setError('');
    setForm({name:row.name||'',class_id:String(row.class_id||''),subject_id:String(row.subject_id||''),total_marks:String(row.total_marks||''),examination_date:row.examination_date?String(row.examination_date).slice(0,10):'',status:row.status==='published'?'published':'draft'});
    setOpen(true);
  };
  const deleteTest=async row=>{
    if(!window.confirm(`Permanently delete test "${row.name}" and all of its saved marks? This cannot be undone.`))return;
    try{await api.delete(`/assessments/${row.id}`);await load();setError('');}
    catch(e){setError(appError(e));}
  };
  const filteredRows=rows.filter(row=>{
    const query=search.trim().toLowerCase();
    const matchesSearch=!query||`${row.name} ${row.class_name||''} ${row.subject_name||''}`.toLowerCase().includes(query);
    return matchesSearch&&(!classFilter||String(row.class_id)===classFilter)&&(!subjectFilter||String(row.subject_id)===subjectFilter);
  });
  const summary=[
    {label:teacherView?'My tests':'Total tests',value:rows.length,Icon:ClipboardList,color:'blue'}
  ];
  const testRows=filteredRows.map(row=>[
    <div className="test-name-cell" key={`name-${row.id}`}><strong>{row.name}</strong><small>Test #{row.id}</small></div>,
    <span className="test-class-tag" key={`class-${row.id}`}>{row.class_name||'—'}</span>,
    <span className="test-subject" key={`subject-${row.id}`}>{row.subject_name||'—'}</span>,
    <strong className="test-total-marks" key={`marks-${row.id}`}>{Number(row.total_marks).toLocaleString()} marks</strong>,
    <span className="test-date" key={`date-${row.id}`}>{row.examination_date?String(row.examination_date).slice(0,10):'Not scheduled'}</span>,
    <div className="action-buttons test-actions" key={`actions-${row.id}`}>
      <button className="table-action icon-only" title="Edit" aria-label={`Edit ${row.name}`} onClick={()=>editTest(row)}><Pencil size={14}/></button>
      <button className="table-action danger icon-only" title="Delete" aria-label={`Delete ${row.name}`} onClick={()=>deleteTest(row)}><Trash2 size={14}/></button>
    </div>
  ]);
  const title=teacherView?'My Tests':'Test Management';
  return <>
    <PageHeader title={title} subtitle={teacherView?'Create tests for your assigned classes and subjects':'Create tests and manage class marks'} action="Create Test" onAction={openForm}/>
    {error&&!open&&<div className="alert error" role="alert">{error}</div>}
    <div className="stat-grid test-summary">{summary.map(({label,value,Icon,color})=><div className="stat-card" key={label}><div className={`stat-icon ${color}`}><Icon size={21}/></div><div><span>{label}</span><strong>{value}</strong></div></div>)}</div>
    <div className="test-toolbar">
      <label className="test-search"><Search size={16}/><input aria-label="Search tests" type="search" placeholder="Search test, class, or subject" value={search} onChange={e=>setSearch(e.target.value)}/></label>
      <label><span>Class</span><select aria-label="Filter tests by class" value={classFilter} onChange={e=>setClassFilter(e.target.value)}><option value="">All classes</option>{classes.map(classItem=><option key={classItem.id} value={classItem.id}>{classItem.name}{classItem.section?` - ${classItem.section}`:''}</option>)}</select></label>
      <label><span>Subject</span><select aria-label="Filter tests by subject" value={subjectFilter} onChange={e=>setSubjectFilter(e.target.value)}><option value="">All subjects</option>{subjects.map(subject=><option key={subject.id} value={subject.id}>{subject.name}{subject.classNames?` - ${subject.classNames}`:''}</option>)}</select></label>
      {(search||classFilter||subjectFilter)&&<button className="secondary" onClick={()=>{setSearch('');setClassFilter('');setSubjectFilter('');}}>Reset</button>}
    </div>
    {open&&<FormModal title={editing?'Edit Test':'Create Test'} onClose={closeForm} onSubmit={submit}>
      {error&&<div className="full-field alert error" role="alert">{error}</div>}
      <label className="full-field">Test name<input value={form.name} onChange={e=>setForm({...form,name:e.target.value})} required maxLength={150} placeholder="e.g. Midterm Examination"/></label>
      <label>Class<select value={form.class_id} onChange={e=>setForm({...form,class_id:e.target.value,subject_id:''})} required><option value="">Select class</option>{classes.map(classItem=><option key={classItem.id} value={classItem.id}>{classItem.name}{classItem.section?` - ${classItem.section}`:''}</option>)}</select></label>
      <label>Subject<select value={form.subject_id} onChange={e=>setForm({...form,subject_id:e.target.value})} required><option value="">Select subject</option>{availableSubjects.map(subject=><option key={subject.id} value={subject.id}>{subject.name}</option>)}</select></label>
      <label>Total marks<input type="number" min="1" step="0.01" value={form.total_marks} onChange={e=>setForm({...form,total_marks:e.target.value})} required/></label>
      <label>Examination date<input type="date" value={form.examination_date} onChange={e=>setForm({...form,examination_date:e.target.value})}/></label>
    </FormModal>}
    <section className="panel test-directory">
      <div className="test-directory-head"><div><span>Assessment records</span><h3>{teacherView?'My tests':'Tests and assessments'}</h3></div><span>{filteredRows.length} of {rows.length} tests{loading?' · Updating':''}</span></div>
      {loading&&!rows.length?<div className="test-empty">Loading tests...</div>:error&&!rows.length?<div className="test-empty">Test records could not be loaded.</div>:!rows.length?<div className="test-empty">No tests have been created yet. Create a test to begin recording class marks.</div>:!filteredRows.length?<div className="test-empty">No tests match the selected search and filters.</div>:<Table headers={['Test','Class','Subject','Total marks','Date','Actions']} rows={testRows}/>}
    </section>
  </>;
}

function Teachers(){
  const [rows,setRows]=useState([]);
  const [classes,setClasses]=useState([]);
  const [subjects,setSubjects]=useState([]);
  const [open,setOpen]=useState(false);
  const [editing,setEditing]=useState(null);
  const [error,setError]=useState('');
  const [loading,setLoading]=useState(true);
  const [search,setSearch]=useState('');
  const [statusFilter,setStatusFilter]=useState('');
  const [form,setForm]=useState({name:'',father_name:'',phone:'',email:'',address:'',password:'',classIds:[],subjectIds:[],active:true});
  const load=useCallback(async()=>{
    setLoading(true);
    try{const {data}=await api.get('/teachers');setRows(data);setError('');}
    catch(e){setRows([]);setError(appError(e));}
    finally{setLoading(false);}
  },[]);
  useEffect(()=>{
    load();
    Promise.all([api.get('/classes'),api.get('/subjects')]).then(([classResponse,subjectResponse])=>{
      setClasses(classResponse.data);setSubjects(subjectResponse.data);
    }).catch(e=>setError(appError(e)));
  },[load]);
  const submit=async e=>{
    e.preventDefault();
    try{
      const payload={...form,name:form.name.trim(),father_name:form.father_name.trim(),phone:form.phone.trim(),email:form.email.trim(),address:form.address.trim(),classIds:form.classIds.map(Number),subjectIds:form.subjectIds.map(Number)};
      if(editing) await api.put(`/teachers/${editing}`,payload);
      else await api.post('/teachers',payload);
      setOpen(false);setEditing(null);setError('');
      setForm({name:'',father_name:'',phone:'',email:'',address:'',password:'',classIds:[],subjectIds:[],active:true});
      setSearch('');setStatusFilter('');
      await load();
    }catch(e){setError(appError(e));}
  };
  const edit=teacher=>{
    setEditing(teacher.id);
    setError('');
    setForm({name:teacher.name||'',father_name:teacher.father_name||'',phone:teacher.phone||'',email:teacher.email||'',address:teacher.address||'',password:'',classIds:(teacher.classIds||[]).map(Number),subjectIds:(teacher.subjectIds||[]).map(Number),active:!!teacher.active});
    setOpen(true);
  };
  const removeTeacher=async teacher=>{
    if(!window.confirm(`Permanently delete "${teacher.name}"? Their account, login access, and assigned classes/subjects will be removed forever.`)) return;
    try{await api.delete(`/teachers/${teacher.id}`);await load();}
    catch(e){setError(appError(e));}
  };
  const createTeacher=()=>{
    setEditing(null);setError('');
    setForm({name:'',father_name:'',phone:'',email:'',address:'',password:'',classIds:[],subjectIds:[],active:true});
    setOpen(true);
  };
  const toggle=(key,id)=>setForm(f=>({...f,[key]:f[key].includes(id)?f[key].filter(x=>x!==id):[...f[key],id]}));
  // Multiple classes can be ticked at once; each ticked class shows its own
  // subject list below. A class implied by a ticked subject appears ticked, and
  // unticking a class also removes that class's ticked subjects.
  const classesOfSubject=id=>(subjects.find(item=>Number(item.id)===Number(id))?.classIds||[]).map(Number);
  const assignedClassIds=[...new Set([...form.classIds.map(Number),...form.subjectIds.flatMap(classesOfSubject)])];
  const orderedAssignedClassIds=classes.map(classItem=>Number(classItem.id)).filter(id=>assignedClassIds.includes(id));
  const toggleAssignClass=classId=>{
    if(assignedClassIds.includes(classId)){
      setForm(f=>({...f,classIds:f.classIds.map(Number).filter(id=>id!==classId),subjectIds:f.subjectIds.filter(id=>!classesOfSubject(id).includes(classId))}));
    }else{
      setForm(f=>({...f,classIds:[...f.classIds.map(Number),classId]}));
    }
  };
  const selectedSubjectLabels=form.subjectIds.map(id=>{
    const subject=subjects.find(item=>Number(item.id)===Number(id));
    return subject?`${subject.name}${subject.classNames?` - ${subject.classNames}`:''}`:null;
  }).filter(Boolean);
  const hasTeacherAssignment=teacher=>(teacher.classIds||[]).length>0||(teacher.subjectIds||[]).length>0;
  const filteredRows=rows.filter(teacher=>{
    const query=search.trim().toLowerCase();
    const matchesSearch=!query||`${teacher.name||''} ${teacher.email||''} ${teacher.phone||''}`.toLowerCase().includes(query);
    return matchesSearch&&(statusFilter===''||(statusFilter==='active'&&hasTeacherAssignment(teacher))||(statusFilter==='inactive'&&!hasTeacherAssignment(teacher)));
  });
  const teacherClassIds=teacher=>{
    const implied=(teacher.subjectIds||[]).flatMap(subjectId=>(subjects.find(item=>Number(item.id)===Number(subjectId))?.classIds||[]).map(Number));
    return [...new Set([...(teacher.classIds||[]).map(Number),...implied])];
  };
  const summaries=[
    {label:'Teacher accounts',value:rows.length,Icon:Users,color:'blue'},
    {label:'Assigned accounts',value:rows.filter(hasTeacherAssignment).length,Icon:GraduationCap,color:'green'},
    {label:'Classes assigned',value:rows.reduce((total,teacher)=>total+teacherClassIds(teacher).length,0),Icon:School,color:'purple'},
    {label:'Subjects assigned',value:rows.reduce((total,teacher)=>total+(teacher.subjectIds||[]).length,0),Icon:BookOpen,color:'orange'}
  ];
  const teacherRows=filteredRows.map(teacher=>{
    // Classes come from the explicit class list plus every class implied by an
    // assigned subject (each subject belongs to exactly one class).
    const assignedClassIds=teacherClassIds(teacher);
    const assignedClasses=assignedClassIds.map(id=>classes.find(classItem=>Number(classItem.id)===Number(id))?.name).filter(Boolean);
    // The Class column already lists this teacher's classes, so subjects are
    // shown by plain name only (duplicate names across classes collapse to one tag).
    const assignedSubjects=[...new Set((teacher.subjectIds||[]).map(id=>subjects.find(subject=>Number(subject.id)===Number(id))?.name).filter(Boolean))];
    const assignmentTags=(items,label)=>items.length?<div className="teacher-assignment-tags">{items.slice(0,2).map(item=><span key={`${label}-${teacher.id}-${item}`}>{item}</span>)}{items.length>2&&<span className="teacher-more-tag">+{items.length-2}</span>}</div>:<span className="teacher-unassigned">No {label.toLowerCase()} assigned</span>;
    return [
      <div className="teacher-name-cell" key={`name-${teacher.id}`}><span>{teacher.name?.charAt(0)?.toUpperCase()||'T'}</span><div><strong>{teacher.name}</strong></div></div>,
      <div className="teacher-contact-cell" key={`contact-${teacher.id}`}><strong>{teacher.email||'—'}</strong><small>{teacher.phone||'No phone provided'}</small></div>,
      <div className="teacher-assignment-cell" key={`assignments-${teacher.id}`}><div><small>Classes</small>{assignmentTags(assignedClasses,'classes')}</div><div><small>Subjects</small>{assignmentTags(assignedSubjects,'subjects')}</div></div>,
      <span className={`teacher-status ${hasTeacherAssignment(teacher)?'active':'deactivated'}`} key={`status-${teacher.id}`}>{hasTeacherAssignment(teacher)?'Active':'Deactivated'}</span>,
      <div className="action-buttons teacher-actions" key={`actions-${teacher.id}`}>
        <button className="table-action icon-only" title="Edit" aria-label={`Edit ${teacher.name}`} onClick={()=>edit(teacher)}><Pencil size={14}/></button>
        {teacher.active&&<button className="table-action danger icon-only" title="Delete" aria-label={`Delete ${teacher.name}`} onClick={()=>removeTeacher(teacher)}><Trash2 size={14}/></button>}
      </div>
    ];
  });
  return <>
    <PageHeader title="Teacher Management" subtitle="Manage teacher accounts, access, and assigned classes/subjects" action="Create Account" onAction={createTeacher}/>
    {error&&!open&&<div className="alert error" role="alert">{error}</div>}
    <div className="stat-grid teacher-summary">{summaries.map(({label,value,Icon,color})=><div className="stat-card" key={label}><div className={`stat-icon ${color}`}><Icon size={21}/></div><div><span>{label}</span><strong>{value}</strong></div></div>)}</div>
    <div className="teacher-toolbar">
      <label className="teacher-search"><Search size={16}/><input aria-label="Search teachers" type="search" placeholder="Search name, email, or phone" value={search} onChange={e=>setSearch(e.target.value)}/></label>
      <label><span>Account status</span><select aria-label="Filter teachers by status" value={statusFilter} onChange={e=>setStatusFilter(e.target.value)}><option value="">All accounts</option><option value="active">Assigned (Active)</option><option value="inactive">Not assigned (Deactivated)</option></select></label>
      {(search||statusFilter)&&<button className="secondary" onClick={()=>{setSearch('');setStatusFilter('');}}>Reset</button>}
    </div>
    {open&&<FormModal title={editing?'Edit Teacher Account':'Create Teacher Account'} onClose={()=>{setOpen(false);setEditing(null);setError('');}} onSubmit={submit}>
      {error&&<div className="full-field alert error" role="alert">{error}</div>}
      <label>Name<input value={form.name} onChange={e=>setForm({...form,name:e.target.value})} required maxLength={150}/></label>
      <label>Father name<input value={form.father_name} onChange={e=>setForm({...form,father_name:e.target.value})}/></label>
      <label>Phone<input type="tel" value={form.phone} onChange={e=>setForm({...form,phone:e.target.value})}/></label>
      <label>Email<input type="email" value={form.email} onChange={e=>setForm({...form,email:e.target.value})} required/></label>
      <PasswordInput label={editing?'New password (optional)':'Password'} value={form.password} onChange={e=>setForm({...form,password:e.target.value})} placeholder={editing?'Leave blank to keep current password':'Enter password'} required={!editing}/>
      <label className="full-field">Address<input value={form.address} onChange={e=>setForm({...form,address:e.target.value})}/></label>
      <label className="full-field">Account status<select value={form.active?'active':'inactive'} onChange={e=>setForm({...form,active:e.target.value==='active'})}><option value="active">Active</option><option value="inactive">Inactive</option></select></label>
      <div className="full-field teacher-assignment-picker"><strong>Assigned subjects</strong><p>Tick one or more classes, then tick the subjects this teacher teaches in each class. The teacher only sees those classes' students, attendance, tests, and results.</p><div className="assign-class-checks"><span>Classes</span><div className="check-grid">{classes.map(classItem=><label key={classItem.id}><input type="checkbox" checked={assignedClassIds.includes(Number(classItem.id))} onChange={()=>toggleAssignClass(Number(classItem.id))}/>{classItem.name}{classItem.section?` - ${classItem.section}`:''}</label>)}</div></div>{orderedAssignedClassIds.length?orderedAssignedClassIds.map(classId=>{const classItem=classes.find(item=>Number(item.id)===classId);const classSubjects=subjects.filter(subject=>(subject.classIds||[]).map(Number).includes(classId));return <div className="subject-class-group" key={classId}><span className="subject-class-group-title">{classItem?.name||'Class'}{classItem?.section?` - ${classItem.section}`:''}</span>{classSubjects.length?<div className="check-grid">{classSubjects.map(subject=><label key={subject.id}><input type="checkbox" checked={form.subjectIds.includes(Number(subject.id))} onChange={()=>toggle('subjectIds',Number(subject.id))}/>{subject.name}</label>)}</div>:<p>No subjects added to this class yet. Add them from Classes first.</p>}</div>}):<p>Tick one or more classes above to show their subjects.</p>}{form.subjectIds.length>0?<p className="subject-selected-summary"><strong>{form.subjectIds.length}</strong> subject(s) selected: {selectedSubjectLabels.join(', ')}</p>:orderedAssignedClassIds.length>0?<p className="subject-selected-summary">No subjects ticked yet — a class alone does not give access; tick at least one subject.</p>:null}</div>
    </FormModal>}
    <section className="panel teacher-directory">
      <div className="teacher-directory-head"><div><span>Staff directory</span><h3>Teacher accounts</h3></div><span>{filteredRows.length} of {rows.length} teachers{loading?' · Updating':''}</span></div>
      {loading&&!rows.length?<div className="teacher-empty">Loading teacher accounts...</div>:error&&!rows.length?<div className="teacher-empty">Teacher accounts could not be loaded.</div>:!rows.length?<div className="teacher-empty">No teacher accounts found. Create an account to assign classes and subjects.</div>:!filteredRows.length?<div className="teacher-empty">No teachers match the current search or status filter.</div>:<Table headers={['Teacher','Contact','Class','Status','Actions']} rows={teacherRows}/>}
    </section>
  </>;
}

function Fees(){
  const [rows,setRows]=useState([]);
  const [selected,setSelected]=useState(null);
  const [amount,setAmount]=useState('');
  const [search,setSearch]=useState('');
  const [filter,setFilter]=useState('all');
  const [error,setError]=useState('');
  const [notice,setNotice]=useState('');
  const [date,setDate]=useState(localDateString());
  const load=useCallback(async()=>{
    try{
      const {data}=await api.get('/fees',{params:{month:localDateString().slice(0,7)}});
      setRows(data);
      setError('');
    }catch(e){setError(appError(e));}
  },[]);
  useEffect(()=>{load();},[load]);
  const pay=async e=>{
    e.preventDefault();
    try{
      await api.post('/fees/payments',{student_id:selected.id,amount:Number(amount),payment_date:date,month:date.slice(0,7),payment_method:'Cash'});
      setSelected(null);setAmount('');setError('');setNotice('Payment recorded successfully');await load();
    }catch(e){setError(appError(e));}
  };
  const today=localDateString();
  const totals={
    monthly:rows.reduce((sum,row)=>sum+Number(row.monthly_fee||0),0),
    collected:rows.reduce((sum,row)=>sum+Number(row.paid||0),0),
    pending:rows.reduce((sum,row)=>sum+Number(row.pending||0),0)
  };
  const filteredRows=rows.filter(row=>{
    const query=search.trim().toLowerCase();
    const matchesSearch=!query||`${row.roll_number} ${row.name} ${row.class_name||''}`.toLowerCase().includes(query);
    const dueDate=row.next_due_date?String(row.next_due_date).slice(0,10):'';
    const status=Number(row.pending)<=0?'paid':dueDate&&dueDate<today?'overdue':'pending';
    return matchesSearch&&(filter==='all'||filter===status);
  });
  const summary=[
    {label:'Monthly Fees',value:totals.monthly,Icon:WalletCards,color:'blue'},
    {label:'Collected This Month',value:totals.collected,Icon:CircleDollarSign,color:'green'},
    {label:'Outstanding Balance',value:totals.pending,Icon:TrendingDown,color:'orange'}
  ];
  return <>
    <PageHeader title="Fee Management" subtitle="Monitor collections, outstanding balances, and due dates"/>
    {error&&!selected&&<div className="alert error">{error}</div>}
    {notice&&<div className="alert success">{notice}</div>}
    <div className="stat-grid fee-summary">{summary.map(({label,value,Icon,color})=><div className="stat-card" key={label}><div className={`stat-icon ${color}`}><Icon size={21}/></div><div><span>{label}</span><strong>PKR {value.toLocaleString()}</strong></div></div>)}</div>
    <div className="toolbar fee-toolbar">
      <label className="search-box"><Search size={16}/><input type="search" aria-label="Search fees" placeholder="Search student, roll, or class" value={search} onChange={e=>setSearch(e.target.value)}/></label>
      <select aria-label="Filter fees" value={filter} onChange={e=>setFilter(e.target.value)}><option value="all">All students</option><option value="pending">Outstanding</option><option value="overdue">Overdue</option><option value="paid">Paid</option></select>
    </div>
    {selected&&<FormModal title={`Record Payment — ${selected.name}`} onClose={()=>{setSelected(null);setError('');}} onSubmit={pay}>{error&&<div className="full-field alert error">{error}</div>}<div className="full-field fee-payment-context">Outstanding balance: <strong>PKR {Number(selected.pending).toLocaleString()}</strong></div><label>Amount<input type="number" min="0.01" step="0.01" value={amount} onChange={e=>setAmount(e.target.value)} max={selected.pending} required/></label><label>Payment Date<input type="date" value={date} onChange={e=>setDate(e.target.value)} required/></label></FormModal>}
    <section className="panel"><Table headers={['Student','Class','Monthly Fee','Paid This Month','Balance','Next Due','Status','Actions']} rows={filteredRows.map(r=>{
      const pending=Number(r.pending);
      const dueDate=r.next_due_date?String(r.next_due_date).slice(0,10):'';
      const status=pending<=0?{label:'Paid',kind:'paid'}:dueDate&&dueDate<today?{label:'Overdue',kind:'overdue'}:dueDate===today?{label:'Due Today',kind:'due'}:{label:'Pending',kind:'pending'};
      const phone=normalizeWhatsAppNumber(r.guardian_phone);
      const message=`Assalam-o-Alaikum ${r.guardian_name||'Guardian'}, ${r.name} has an outstanding fee balance of PKR ${pending.toLocaleString()}. Please contact LMS Rising Star Academy for details.`;
      const reminder=pending>0?(phone?<a className="whatsapp-reminder" href={`https://wa.me/${phone}?text=${encodeURIComponent(message)}`} target="_blank" rel="noopener noreferrer" aria-label={`WhatsApp fee reminder for ${r.name}`}><MessageCircle size={14}/>WhatsApp</a>:<span className="no-guardian-phone">No phone</span>):'—';
      const dueLabel=dueDate?new Date(`${dueDate}T00:00:00`).toLocaleDateString():'—';
      return [<div className="fee-student-cell" key={r.id}><strong>{r.name}</strong><span>Roll {r.roll_number}</span></div>,r.class_name||'—',`PKR ${Number(r.monthly_fee).toLocaleString()}`,`PKR ${Number(r.paid).toLocaleString()}`,<strong className={pending>0?'fee-balance-pending':'fee-balance-paid'} key={`balance-${r.id}`}>PKR ${pending.toLocaleString()}</strong>,dueLabel,<span className={`fee-status ${status.kind}`} key={`status-${r.id}`}>{status.label}</span>,<div className="action-buttons"><button className="table-action" disabled={pending<=0} onClick={()=>{setError('');setAmount('');setSelected(r);}}>Pay</button>{reminder}</div>];
    })}/></section>
  </>;
}

function FinancialManagement(){
  const [rows,setRows]=useState([]);
  const [filter,setFilter]=useState('all');
  const [open,setOpen]=useState(false);
  const [error,setError]=useState('');
  const [form,setForm]=useState({type:'expense',title:'',category:'',source:'',amount:'',date:localDateString(),payment_method:'Cash',description:''});
  const load=useCallback(async()=>{
    try{
      const [expenseResponse,incomeResponse]=await Promise.all([api.get('/expenses'),api.get('/income')]);
      const expenses=expenseResponse.data.map(row=>({...row,kind:'expense',type:'Expense',detail:row.category||'—',date:row.expense_date,method:row.payment_method||'—'}));
      const income=incomeResponse.data.map(row=>({...row,kind:'income',type:'Income',detail:row.source||'—',date:row.income_date,method:'—'}));
      setRows([...expenses,...income].sort((a,b)=>new Date(b.date)-new Date(a.date)));
      setError('');
    }catch(e){setError(appError(e));}
  },[]);
  useEffect(()=>{load();},[load]);
  const totalIncome=rows.filter(row=>row.kind==='income').reduce((total,row)=>total+Number(row.amount),0);
  const totalExpenses=rows.filter(row=>row.kind==='expense').reduce((total,row)=>total+Number(row.amount),0);
  const visibleRows=filter==='all'?rows:rows.filter(row=>row.kind===filter);
  const resetForm=()=>setForm({type:'expense',title:'',category:'',source:'',amount:'',date:localDateString(),payment_method:'Cash',description:''});
  const submit=async e=>{
    e.preventDefault();
    try{
      const amount=Number(form.amount);
      if(form.type==='expense'){
        await api.post('/expenses',{title:form.title,category:form.category,amount,expense_date:form.date,payment_method:form.payment_method,description:form.description});
      }else{
        await api.post('/income',{title:form.title,source:form.source,amount,income_date:form.date,description:form.description});
      }
      setOpen(false);
      resetForm();
      await load();
    }catch(e){setError(appError(e));}
  };
  const summaries=[
    {label:'Total Income',value:totalIncome,Icon:TrendingUp,color:'green'},
    {label:'Total Expenses',value:totalExpenses,Icon:TrendingDown,color:'red'},
    {label:'Net Balance',value:totalIncome-totalExpenses,Icon:CircleDollarSign,color:'blue'}
  ];
  return <>
    <PageHeader title="Financial Management" subtitle="Track income and expenses in one place" action="Add Transaction" onAction={()=>{setError('');resetForm();setOpen(true);}}/>
    {error&&<div className="alert error">{error}</div>}
    <div className="stat-grid finance-summary">{summaries.map(({label,value,Icon,color})=><div className="stat-card" key={label}><div className={`stat-icon ${color}`}><Icon size={21}/></div><div><span>{label}</span><strong>PKR {value.toLocaleString()}</strong></div></div>)}</div>
    <div className="toolbar finance-toolbar"><strong>Transactions</strong><select aria-label="Filter transactions" value={filter} onChange={e=>setFilter(e.target.value)}><option value="all">All transactions</option><option value="income">Income</option><option value="expense">Expenses</option></select></div>
    {open&&<FormModal title="Add Financial Transaction" onClose={()=>setOpen(false)} onSubmit={submit}>
      <label>Transaction Type<select value={form.type} onChange={e=>setForm({...form,type:e.target.value})}><option value="expense">Expense</option><option value="income">Income</option></select></label>
      <label>Title<input value={form.title} onChange={e=>setForm({...form,title:e.target.value})} required/></label>
      {form.type==='expense'
        ? <label>Category<select value={form.category} onChange={e=>setForm({...form,category:e.target.value})}><option value="">Select</option><option>Electricity</option><option>Rent</option><option>Salaries</option><option>Internet</option><option>Stationery</option><option>Maintenance</option><option>Other</option></select></label>
        : <label>Source<input value={form.source} onChange={e=>setForm({...form,source:e.target.value})}/></label>}
      <label>Amount<input type="number" min="0.01" step="0.01" value={form.amount} onChange={e=>setForm({...form,amount:e.target.value})} required/></label>
      <label>Date<input type="date" value={form.date} onChange={e=>setForm({...form,date:e.target.value})} required/></label>
      {form.type==='expense'&&<label>Payment Method<select value={form.payment_method} onChange={e=>setForm({...form,payment_method:e.target.value})}><option>Cash</option><option>Bank</option><option>Mobile Wallet</option></select></label>}
      <label className="full-field">Description<input value={form.description} onChange={e=>setForm({...form,description:e.target.value})}/></label>
    </FormModal>}
    <section className="panel"><Table headers={['Type','Title','Category / Source','Amount','Date','Method']} rows={visibleRows.map(row=>[<span className={`finance-type ${row.kind}`} key={row.id}>{row.type}</span>,row.title,row.detail,`PKR ${Number(row.amount).toLocaleString()}`,new Date(`${String(row.date).slice(0,10)}T00:00:00`).toLocaleDateString(),row.method])}/></section>
  </>;
}

function FinancialReports({role='admin'}){
  const isAdmin=role==='admin';
  const isStudent=role==='student';
  const [reportCategory,setReportCategory]=useState('');
  const [reportScope,setReportScope]=useState('');
  const effectiveScope=isStudent?'student':reportCategory==='award'?'class':reportScope;
  const reportType=reportCategory&&effectiveScope?`${effectiveScope}-${reportCategory}`:'';
  const [classes,setClasses]=useState([]);
  const [allStudents,setAllStudents]=useState([]);
  const [subjects,setSubjects]=useState([]);
  const [assessments,setAssessments]=useState([]);
  const [classId,setClassId]=useState('');
  const [studentId,setStudentId]=useState('');
  const [testSubjectId,setTestSubjectId]=useState('');
  const [selectedSubjectIds,setSelectedSubjectIds]=useState([]);
  const [studentSearch,setStudentSearch]=useState('');
  const [studentPickerOpen,setStudentPickerOpen]=useState(false);
  const [selectedTestIds,setSelectedTestIds]=useState([]);
  const [error,setError]=useState('');
  const [loadingOptions,setLoadingOptions]=useState(true);
  const [generating,setGenerating]=useState(false);
  const [studentStatusFilter,setStudentStatusFilter]=useState('');
  const [pdfSelectOpen,setPdfSelectOpen]=useState(false);
  const [pdfStep,setPdfStep]=useState(1);
  const [selectedPdfIds,setSelectedPdfIds]=useState([]);
  const [selectedPdfFields,setSelectedPdfFields]=useState(ALL_STUDENT_PDF_FIELDS);
  const [downloadingPdf,setDownloadingPdf]=useState(false);
  useEffect(()=>{
    const loadOptions=isStudent
      ? Promise.all([api.get('/assessments'),api.get('/subjects')])
          .then(([assessmentResponse,subjectResponse])=>{
            setAssessments(assessmentResponse.data);
            setSubjects(subjectResponse.data);
          })
      : Promise.all([api.get('/classes'),api.get('/students'),api.get('/assessments'),api.get('/subjects')])
          .then(([classResponse,studentResponse,assessmentResponse,subjectResponse])=>{
            setClasses(classResponse.data);
            setAllStudents(studentResponse.data);
            setAssessments(assessmentResponse.data);
            setSubjects(subjectResponse.data);
          });
    loadOptions
      .catch(e=>setError(appError(e)))
      .finally(()=>setLoadingOptions(false));
  },[isStudent]);
  const students=allStudents.filter(student=>student.status==='active');
  const availableAssessments=assessments.filter(a=>a.status==='published');
  const classAssessments=availableAssessments.filter(a=>String(a.class_id)===classId);
  const filteredClassAssessments=classAssessments.filter(a=>!testSubjectId||String(a.subject_id)===testSubjectId);
  const filteredStudentAssessments=availableAssessments.filter(a=>!testSubjectId||String(a.subject_id)===testSubjectId);
  const classTestSubjectOptions=subjects.filter(subject=>(subject.classIds||[]).map(Number).includes(Number(classId)));
  const studentTestSubjectIds=new Set(availableAssessments.map(assessment=>Number(assessment.subject_id)));
  const studentTestSubjectOptions=subjects.filter(subject=>studentTestSubjectIds.has(Number(subject.id)));
  const filteredStudents=students.filter(student=>`${student.roll_number} ${student.name}`.toLowerCase().includes(studentSearch.trim().toLowerCase()));
  const selectedStudent=students.find(student=>String(student.id)===String(studentId));
  const classReport=reportType==='class-attendance'||reportType==='class-test'||reportType==='class-award';
  const studentReport=reportType==='student-attendance'||reportType==='student-test';
  const dateReport=reportType==='class-attendance'||reportType==='student-attendance';
  const subjectClassId=reportType==='class-attendance'?classId:reportType==='student-attendance'?selectedStudent?.class_id:'';
  const selectedStudentSubjects=Array.isArray(selectedStudent?.subject_ids)?selectedStudent.subject_ids.map(Number):[];
  const availableSubjects=subjects.filter(subject=>
    (subject.classIds||[]).map(Number).includes(Number(subjectClassId))&&
    (!selectedStudentSubjects.length||selectedStudentSubjects.includes(Number(subject.id)))
  );
  const subjectOptionKey=availableSubjects.map(subject=>subject.id).join(',');
  useEffect(()=>{
    setSelectedSubjectIds(subjectOptionKey?subjectOptionKey.split(','):[]);
  },[subjectOptionKey]);
  const testOptions=reportType==='class-test'?filteredClassAssessments:reportType==='student-test'?filteredStudentAssessments:[];
  const testOptionKey=testOptions.map(assessment=>assessment.id).join(',');
  useEffect(()=>{
    setSelectedTestIds(testOptionKey?testOptionKey.split(','):[]);
  },[testOptionKey]);
  const toggleTestId=id=>setSelectedTestIds(current=>current.includes(String(id))?current.filter(item=>item!==String(id)):[...current,String(id)]);
  const allTestsSelected=testOptions.length>0&&testOptions.every(test=>selectedTestIds.includes(String(test.id)));
  const selectAllTests=()=>setSelectedTestIds(testOptions.map(test=>String(test.id)));
  const clearAllTests=()=>setSelectedTestIds([]);
  const isStudentActive=student=>(student.subject_ids||[]).length>0;
  const activeInfoCount=allStudents.filter(isStudentActive).length;
  const inactiveInfoCount=allStudents.length-activeInfoCount;
  const infoStudents=allStudents.filter(student=>{
    if(studentStatusFilter==='active') return isStudentActive(student);
    if(studentStatusFilter==='inactive') return !isStudentActive(student);
    return true;
  });
  const studentStatusLabel=studentStatusFilter==='active'?'Active':studentStatusFilter==='inactive'?'Deactivated':'All (Active & Deactivated)';
  const classInfoStudents=allStudents.filter(student=>{
    if(classId&&String(student.class_id)!==String(classId)) return false;
    if(testSubjectId&&!(student.subject_ids||[]).map(Number).includes(Number(testSubjectId))) return false;
    return true;
  });
  const selectedClassInfo=classes.find(c=>String(c.id)===String(classId));
  const selectedSubjectInfo=subjects.find(s=>String(s.id)===String(testSubjectId));
  const classInfoLabel=selectedClassInfo?`${selectedClassInfo.name}${selectedClassInfo.section?` - ${selectedClassInfo.section}`:''}${selectedSubjectInfo?` — ${selectedSubjectInfo.name}`:' — All subjects'}`:'All classes';
  const activeModalStudents=reportType==='class-info'?classInfoStudents:infoStudents;
  const modalTitle=reportType==='class-info'?`Download Class Information PDF — ${classInfoLabel}`:`Download Student Information PDF — ${studentStatusLabel}`;
  const allInfoPdfSelected=activeModalStudents.length>0&&activeModalStudents.every(student=>selectedPdfIds.includes(Number(student.id)));
  const toggleInfoPdfStudent=id=>setSelectedPdfIds(current=>current.includes(id)?current.filter(item=>item!==id):[...current,id]);
  const toggleAllInfoPdf=()=>setSelectedPdfIds(allInfoPdfSelected?[]:activeModalStudents.map(student=>Number(student.id)));
  const toggleInfoPdfField=key=>setSelectedPdfFields(current=>current.includes(key)?current.filter(item=>item!==key):[...current,key]);
  const allInfoPdfFieldsSelected=ALL_STUDENT_PDF_FIELDS.every(key=>selectedPdfFields.includes(key));
  const toggleAllInfoPdfFields=()=>setSelectedPdfFields(allInfoPdfFieldsSelected?[]:ALL_STUDENT_PDF_FIELDS);
  const closeInfoPdfSelection=()=>{if(downloadingPdf)return;setPdfSelectOpen(false);setSelectedPdfIds([]);};
  const downloadStudentInfoPdf=async()=>{
    if(downloadingPdf)return;
    if(!selectedPdfIds.length){setError('Select at least one student to download');return;}
    if(!selectedPdfFields.length){setError('Select at least one field to include in the PDF');return;}
    setDownloadingPdf(true);setError('');
    try{
      const params=reportType==='class-info'
        ? {type:'classes',...(classId?{classId}:{}),...(testSubjectId?{subjectId:testSubjectId}:{}),studentIds:selectedPdfIds.join(','),fields:selectedPdfFields.join(',')}
        : {type:'students',studentIds:selectedPdfIds.join(','),fields:selectedPdfFields.join(','),status:studentStatusFilter||'all'};
      const response=await api.get('/reports/pdf',{params,responseType:'blob'});
      const url=window.URL.createObjectURL(response.data);
      const anchor=document.createElement('a');
      const disposition=response.headers['content-disposition'];
      anchor.href=url;
      anchor.download=disposition?.match(/filename="?([^";]+)"?/i)?.[1]||(reportType==='class-info'?'class-information-report.pdf':'students-report.pdf');
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(()=>window.URL.revokeObjectURL(url),1000);
      closeInfoPdfSelection();
    }catch(e){
      const responseData=e.response?.data;
      if(responseData instanceof Blob){
        const text=await responseData.text();
        try{setError(JSON.parse(text).message||appError(e));}
        catch{setError(text||appError(e));}
      }else setError(appError(e));
    }finally{setDownloadingPdf(false);}
  };
  const downloadReport=async event=>{
    event.preventDefault();
    if(!reportCategory){setError(isAdmin?'Select a report type (Attendance, Test, Award List, or Personal Information)':'Select a report type (Test)');return;}
    if(!isStudent&&reportCategory!=='award'&&!reportScope){setError('Select Class or Student');return;}
    if(reportType==='student-info'){
      if(loadingOptions) return;
      if(!studentStatusFilter){
        setError('Select student status (Active, Deactivated, or All)');
        return;
      }
      if(!infoStudents.length){
        setError(`No ${studentStatusFilter==='active'?'active':studentStatusFilter==='inactive'?'deactivated':''} students found`.replace(/\s+/g,' '));
        return;
      }
      setError('');
      setSelectedPdfIds(infoStudents.map(student=>Number(student.id)));
      setPdfStep(1);
      setPdfSelectOpen(true);
      return;
    }
    if(reportType==='class-info'){
      if(loadingOptions) return;
      if(!classInfoStudents.length){
        setError('No students found for the selected class and subject');
        return;
      }
      setError('');
      setSelectedPdfIds(classInfoStudents.map(student=>Number(student.id)));
      setPdfStep(2);
      setPdfSelectOpen(true);
      return;
    }
    if(studentReport&&!isStudent&&!studentId){
      setError('Choose a student from the search results');
      setStudentPickerOpen(true);
      return;
    }
    if(dateReport&&!isStudent&&!selectedSubjectIds.length){
      setError('Select at least one subject');
      return;
    }
    if((reportType==='class-test'||reportType==='student-test')&&testOptions.length&&!selectedTestIds.length){
      setError('Select at least one test');
      return;
    }
    if(reportType==='class-award'&&!testSubjectId){
      setError('Select a subject');
      return;
    }
    setError('');
    setGenerating(true);
    try{
      const params={type:reportType};
      if(reportType==='class-attendance'){
        Object.assign(params,{classId,subjectIds:selectedSubjectIds.join(',')});
      }else if(reportType==='student-attendance'){
        if(!isStudent)Object.assign(params,{studentId,subjectIds:selectedSubjectIds.join(',')});
      }else if(reportType==='class-test'){
        Object.assign(params,{classId});
        if(selectedTestIds.length)params.assessmentIds=selectedTestIds.join(',');
        if(testSubjectId)params.subjectId=testSubjectId;
      }else if(reportType==='class-info'){
        params.type='classes';
        if(classId)params.classId=classId;
        if(testSubjectId)params.subjectId=testSubjectId;
      }else if(reportType==='class-award'){
        Object.assign(params,{classId,subjectId:testSubjectId});
      }else{
        if(!isStudent)params.studentId=studentId;
        if(selectedTestIds.length) params.assessmentIds=selectedTestIds.join(',');
        if(testSubjectId)params.subjectId=testSubjectId;
      }
      const response=await api.get('/reports/pdf',{params,responseType:'blob'});
      const url=window.URL.createObjectURL(response.data);
      const anchor=document.createElement('a');
      const disposition=response.headers['content-disposition'];
      anchor.href=url;
      anchor.download=disposition?.match(/filename="?([^";]+)"?/i)?.[1]||`${reportType}-report.pdf`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(()=>window.URL.revokeObjectURL(url),1000);
    }catch(e){
      const responseData=e.response?.data;
      if(responseData instanceof Blob){
        const text=await responseData.text();
        try{setError(JSON.parse(text).message||appError(e));}
        catch{setError(text||appError(e));}
      }else setError(appError(e));
    }finally{setGenerating(false);}
  };
  return <>
    <PageHeader title="Report PDF" subtitle={isAdmin?'Generate and download attendance, test, award, student, and class reports':'Generate and download test reports'}/>
    {error&&<div className="alert error">{error}</div>}
    <section className="panel report-builder">
      <div className="report-builder-heading"><FileBarChart size={22}/><div><strong>PDF Report</strong><span>Choose the report, apply filters, and download it.</span></div></div>
      <form className="form-grid report-filter-grid" onSubmit={downloadReport}>
        <label>Report Type<select aria-label="Report Type" value={reportCategory} onChange={e=>{setReportCategory(e.target.value);setClassId('');setStudentId('');setTestSubjectId('');setStudentSearch('');setStudentPickerOpen(false);setSelectedTestIds([]);setStudentStatusFilter('');setPdfSelectOpen(false);setError('');}} required>
          <option value="">Select report type</option>
          {isAdmin&&<option value="attendance">Attendance</option>}
          <option value="test">Test</option>
          {isAdmin&&<option value="award">Award List</option>}
          {isAdmin&&<option value="info">Personal Information</option>}
        </select></label>
        {reportCategory&&reportCategory!=='award'&&!isStudent&&<label>Report For<select aria-label="Report For" value={reportScope} onChange={e=>{setReportScope(e.target.value);setClassId('');setStudentId('');setTestSubjectId('');setStudentSearch('');setStudentPickerOpen(false);setSelectedTestIds([]);setStudentStatusFilter('');setPdfSelectOpen(false);setError('');}} required>
          <option value="">Select class or student</option>
          <option value="class">Class</option>
          <option value="student">Student</option>
        </select></label>}
        {reportType==='student-info'&&<label>Student Status<select aria-label="Filter student information report by status" value={studentStatusFilter} onChange={e=>{setStudentStatusFilter(e.target.value);setPdfSelectOpen(false);setError('');}} required><option value="">Select status</option><option value="active">{loadingOptions?'Active':`Active (${activeInfoCount})`}</option><option value="inactive">{loadingOptions?'Deactivated':`Deactivated (${inactiveInfoCount})`}</option><option value="all">{loadingOptions?'All (Active & Deactivated)':`All (Active & Deactivated) (${allStudents.length})`}</option></select></label>}
        {reportType==='class-info'&&<label>Class<select value={classId} onChange={e=>{setClassId(e.target.value);setTestSubjectId('');setPdfSelectOpen(false);setError('');}}><option value="">All classes</option>{classes.map(c=><option key={c.id} value={c.id}>{c.name}{c.section?` - ${c.section}`:''}</option>)}</select></label>}
        {reportType==='class-info'&&<label>Subject<select aria-label="Filter class information by subject" value={testSubjectId} onChange={e=>{setTestSubjectId(e.target.value);setPdfSelectOpen(false);setError('');}} disabled={!classId}><option value="">All subjects</option>{classTestSubjectOptions.map(subject=><option key={subject.id} value={subject.id}>{subject.name}</option>)}</select></label>}
        {classReport&&<label>Class<select value={classId} onChange={e=>{setClassId(e.target.value);setTestSubjectId('');setSelectedTestIds([]);}} required><option value="">Select class</option>{classes.map(c=><option key={c.id} value={c.id}>{c.name}{c.section?` - ${c.section}`:''}</option>)}</select></label>}
        {studentReport&&!isStudent&&<label className="student-report-picker"><span>Search student</span><div className="student-report-search-wrap"><Search size={15}/><input type="search" aria-label="Search student by name or roll number" aria-autocomplete="list" aria-expanded={studentPickerOpen} value={studentPickerOpen?studentSearch:selectedStudent?`${selectedStudent.roll_number} - ${selectedStudent.name}`:studentSearch} onFocus={()=>{setStudentSearch('');setStudentPickerOpen(true);}} onBlur={()=>setStudentPickerOpen(false)} onChange={e=>{setStudentSearch(e.target.value);setStudentId('');setTestSubjectId('');setSelectedTestIds([]);setStudentPickerOpen(true);}} placeholder="Search by student name or roll number" autoComplete="off"/></div>{studentPickerOpen&&<div className="student-report-dropdown" role="listbox">{loadingOptions?<div className="student-report-empty">Loading students...</div>:filteredStudents.length?filteredStudents.map(student=><button type="button" key={student.id} role="option" aria-selected={String(student.id)===String(studentId)} className="student-report-option" onMouseDown={e=>e.preventDefault()} onClick={()=>{setStudentId(String(student.id));setStudentSearch('');setTestSubjectId('');setSelectedTestIds([]);setStudentPickerOpen(false);}}><strong>{student.roll_number} - {student.name}</strong>{student.class_name&&<small>{student.class_name}</small>}</button>):<div className="student-report-empty">No matching students</div>}</div>}</label>}
        {reportType==='class-test'&&<label>Subject<select aria-label="Filter class tests by subject" value={testSubjectId} onChange={e=>{setTestSubjectId(e.target.value);setSelectedTestIds([]);}} disabled={!classId}><option value="">All subjects</option>{classTestSubjectOptions.map(subject=><option key={subject.id} value={subject.id}>{subject.name}</option>)}</select></label>}
        {reportType==='class-award'&&<label>Subject<select aria-label="Select subject for award list" value={testSubjectId} onChange={e=>{setTestSubjectId(e.target.value);}} disabled={!classId} required><option value="">Select subject</option>{classTestSubjectOptions.map(subject=><option key={subject.id} value={subject.id}>{subject.name}</option>)}</select></label>}
        {reportType==='student-test'&&<label>Subject<select aria-label="Filter student tests by subject" value={testSubjectId} onChange={e=>{setTestSubjectId(e.target.value);setSelectedTestIds([]);}}><option value="">All subjects</option>{studentTestSubjectOptions.map(subject=><option key={subject.id} value={subject.id}>{subject.name}</option>)}</select></label>}
        {(reportType==='class-test'||reportType==='student-test')&&<fieldset className="report-subject-checks">
          <legend>Tests</legend>
          {reportType==='class-test'&&!classId?<p>Select a class to see its tests.</p>:
            !testOptions.length?<p>No published tests found for this selection.</p>:
              <>
                <div className="report-check-actions">
                  <button type="button" className="report-check-btn" onClick={selectAllTests} disabled={!testOptions.length||allTestsSelected}>Select all</button>
                  <button type="button" className="report-check-btn" onClick={clearAllTests} disabled={!selectedTestIds.length}>Clear all</button>
                  <span>{selectedTestIds.length} of {testOptions.length} selected</span>
                </div>
                <div>{testOptions.map(a=><label key={a.id}><input type="checkbox" checked={selectedTestIds.includes(String(a.id))} onChange={()=>toggleTestId(a.id)}/>{reportType==='class-test'?`${a.name} - ${a.subject_name}`:`${a.name} - ${a.class_name} - ${a.subject_name}`}</label>)}</div>
              </>}
          <small>Tick the tests you want in the report; all tests are selected by default.</small>
        </fieldset>}
        {dateReport&&!isStudent&&<fieldset className="report-subject-checks">
          <legend>Subjects</legend>
          {!subjectClassId?<p>{reportType==='class-attendance'?'Select a class to see its subjects.':'Select a student to see their subjects.'}</p>:
            !availableSubjects.length?<p>No subjects are assigned for this selection.</p>:
              <div>{availableSubjects.map(subject=><label key={subject.id}><input type="checkbox" checked={selectedSubjectIds.includes(String(subject.id))} onChange={event=>setSelectedSubjectIds(current=>event.target.checked?[...current,String(subject.id)]:current.filter(id=>id!==String(subject.id)))}/>{subject.name}</label>)}</div>}
          <small>Attendance is recorded by class and date; selected subjects are included in the PDF details.</small>
        </fieldset>}
        <div className="report-download-actions"><button className="primary" disabled={generating||loadingOptions||(studentReport&&!isStudent&&!studentId)||(dateReport&&!isStudent&&!selectedSubjectIds.length)||((reportType==='class-test'||reportType==='student-test')&&testOptions.length&&!selectedTestIds.length)||(reportType==='class-award'&&(!classId||!testSubjectId))}><Download size={17}/>{generating?'Preparing PDF...':'Download PDF'}</button></div>
      </form>
    </section>
    {pdfSelectOpen&&<div className="modal-backdrop"><section className="modal pdf-select-modal" role="dialog" aria-modal="true" aria-labelledby="report-pdf-select-title">
      <div className="modal-head"><h3 id="report-pdf-select-title">{modalTitle}</h3><button type="button" onClick={closeInfoPdfSelection} aria-label="Close"><X size={18}/></button></div>
      <div className="pdf-steps">
        <span className={pdfStep===1?'active':'done'}>1. Students</span>
        <ChevronRight size={14}/>
        <span className={pdfStep===2?'active':''}>2. Fields (columns)</span>
      </div>
      <div className="pdf-select-content">
        {error&&<div className="alert error" role="alert">{error}</div>}
        {pdfStep===1?
          <div className="pdf-select-section">
            <div className="pdf-select-toolbar">
              <label className="pdf-select-all"><input type="checkbox" checked={allInfoPdfSelected} onChange={toggleAllInfoPdf}/><span>Select students</span></label>
              <strong>{selectedPdfIds.length} of {activeModalStudents.length} selected</strong>
            </div>
            <div className="pdf-select-list">
              {activeModalStudents.map(student=>{
                const id=Number(student.id);
                const checked=selectedPdfIds.includes(id);
                return <label key={student.id} className={checked?'selected':''}>
                  <input type="checkbox" checked={checked} onChange={()=>toggleInfoPdfStudent(id)} aria-label={`Include ${student.name} in the PDF`}/>
                  <span className="pdf-select-avatar">{student.name?.charAt(0)?.toUpperCase()||'S'}</span>
                  <span className="pdf-select-info"><strong>{student.name}</strong><small>Roll {student.roll_number||'—'} · {student.class_name||'Not assigned'} · {(student.subject_ids||[]).length?'Active':'Deactivated'}</small></span>
                </label>;
              })}
            </div>
          </div>
        :
          <div className="pdf-select-section">
            <div className="pdf-step-summary"><strong>{selectedPdfIds.length} student{selectedPdfIds.length===1?'':'s'} selected</strong><span>Choose the fields (columns) to include in the PDF</span></div>
            <div className="pdf-select-toolbar">
              <label className="pdf-select-all"><input type="checkbox" checked={allInfoPdfFieldsSelected} onChange={toggleAllInfoPdfFields}/><span>Select all fields</span></label>
              <strong>{selectedPdfFields.length} of {ALL_STUDENT_PDF_FIELDS.length} selected</strong>
            </div>
            <div className="pdf-field-grid">
              {STUDENT_PDF_FIELDS.map(([key,label])=>{
                const checked=selectedPdfFields.includes(key);
                return <label key={key} className={checked?'selected':''}>
                  <input type="checkbox" checked={checked} onChange={()=>toggleInfoPdfField(key)} aria-label={`Include ${label} column`}/>
                  <span>{label}</span>
                </label>;
              })}
            </div>
          </div>}
      </div>
      <div className="modal-actions">
        {pdfStep===1?<>
          <button type="button" className="secondary" onClick={closeInfoPdfSelection} disabled={downloadingPdf}>Cancel</button>
          <button type="button" className="primary" onClick={()=>{setError('');setPdfStep(2);}} disabled={!selectedPdfIds.length}>Next<ChevronRight size={16}/></button>
        </>:<>
          <button type="button" className="secondary" onClick={()=>{setError('');setPdfStep(1);}} disabled={downloadingPdf}>Back</button>
          <button type="button" className="primary" onClick={downloadStudentInfoPdf} disabled={downloadingPdf||!selectedPdfFields.length}><Download size={15}/>{downloadingPdf?'Preparing...':`Download PDF (${selectedPdfIds.length} student${selectedPdfIds.length===1?'':'s'} · ${selectedPdfFields.length} field${selectedPdfFields.length===1?'':'s'})`}</button>
        </>}
      </div>
    </section></div>}
  </>;
}

function TeacherClasses(){
  const [rows,setRows]=useState([]);
  const [subjects,setSubjects]=useState([]);
  const [error,setError]=useState('');
  const [loading,setLoading]=useState(true);
  useEffect(()=>{api.get('/teacher/assignments').then(r=>{setRows(r.data.classes);setSubjects(r.data.subjects);}).catch(e=>setError(appError(e))).finally(()=>setLoading(false));},[]);
  return <>
    <PageHeader title="My Classes" subtitle="Classes and subjects assigned to you"/>
    {error&&<div className="alert error">{error}</div>}
    {loading?<section className="panel teacher-empty">Loading your classes...</section>:!rows.length?<section className="panel teacher-empty">No classes are assigned to you.</section>:rows.map(row=>{
      const classSubjects=subjects.filter(subject=>(subject.classIds||[]).map(Number).includes(Number(row.id)));
      const subjectRows=classSubjects.length
        ?classSubjects.map(subject=>[subject.name])
        :[['No subjects assigned']];
      return <section className="panel teacher-class-panel" key={row.id}>
        <div className="teacher-directory-head"><div><span>Class</span><h3>{row.name}{row.section?` - ${row.section}`:''}</h3></div></div>
        <Table headers={['Assigned Subjects']} rows={subjectRows}/>
      </section>;
    })}
  </>;
}
function TeacherResults({adminView=false}){
  const [assessments,setAssessments]=useState([]);
  const [assessmentId,setAssessmentId]=useState('');
  const [data,setData]=useState(null);
  const [message,setMessage]=useState(null);
  const [search,setSearch]=useState('');
  const [classFilter,setClassFilter]=useState('');
  const [subjectFilter,setSubjectFilter]=useState('');
  const [testsLoading,setTestsLoading]=useState(true);
  const [studentsLoading,setStudentsLoading]=useState(false);
  const [downloading,setDownloading]=useState(false);
  const saveTimers=useRef({});
  useEffect(()=>{
    let active=true;
    api.get('/assessments').then(r=>{if(active)setAssessments(r.data);}).catch(e=>{if(active)setMessage({type:'error',text:appError(e)});}).finally(()=>{if(active)setTestsLoading(false);});
    return ()=>{active=false;};
  },[]);
  useEffect(()=>{
    Object.values(saveTimers.current).forEach(timer=>clearTimeout(timer));
    saveTimers.current={};
    if(!assessmentId){setData(null);setStudentsLoading(false);return;}
    let active=true;
    setData(null);setMessage(null);setSearch('');setStudentsLoading(true);
    api.get(`/results/${assessmentId}`).then(r=>{
      if(active)setData({
        ...r.data,
        students:r.data.students.map(student=>({...student,_savedMarks:student.obtained_marks,_saveStatus:student.obtained_marks===null?'pending':'saved'}))
      });
    }).catch(e=>{if(active)setMessage({type:'error',text:appError(e)});}).finally(()=>{if(active)setStudentsLoading(false);});
    return ()=>{active=false;};
  },[assessmentId]);
  useEffect(()=>()=>Object.values(saveTimers.current).forEach(timer=>clearTimeout(timer)),[]);
  const handleMarksChange=(studentId,value)=>{
    setData(current=>({...current,students:current.students.map(student=>{
      if(student.id!==studentId)return student;
      return {...student,obtained_marks:value,_saveStatus:'saving'};
    })}));
    if(saveTimers.current[studentId])clearTimeout(saveTimers.current[studentId]);
    saveTimers.current[studentId]=setTimeout(async()=>{
      const validMark=value!==''&&Number.isFinite(Number(value))&&Number(value)>=0&&Number(value)<=Number(data.assessment.total_marks);
      if(!validMark){
        setData(current=>({...current,students:current.students.map(student=>student.id===studentId?{...student,_saveStatus:'pending'}:student)}));
        return;
      }
      try{
        await api.post('/results',{assessmentId:Number(assessmentId),results:[{student_id:studentId,obtained_marks:Number(value)}]});
        const studentWasUnmarked=data.students.find(student=>student.id===studentId)?._savedMarks===null;
        setData(current=>({...current,assessment:{...current.assessment,status:'published'},students:current.students.map(student=>student.id===studentId?{...student,_savedMarks:Number(value),_saveStatus:'saved'}:student)}));
        setAssessments(current=>current.map(assessment=>String(assessment.id)===String(assessmentId)?{
          ...assessment,
          status:'published',
          entered_result_count:Number(assessment.entered_result_count)+(studentWasUnmarked?1:0)
        }:assessment));
        setMessage(null);
        const marksComplete=data.students.length>0&&data.students.every(student=>student.id===studentId
          ?isValidMark(value,data.assessment.total_marks)
          :isValidMark(student.obtained_marks,data.assessment.total_marks));
        if(marksComplete)window.dispatchEvent(new Event('teacher-results-updated'));
      }catch(e){
        setData(current=>({...current,students:current.students.map(student=>student.id===studentId?{...student,_saveStatus:'failed'}:student)}));
        setMessage({type:'error',text:appError(e)});
      }finally{
        delete saveTimers.current[studentId];
      }
    },500);
  };
  const downloadSelectedResults=async()=>{
    if(!adminView||!data||downloading)return;
    setMessage(null);
    setDownloading(true);
    try{
      const response=await api.get(`/results/${data.assessment.id}/pdf`,{responseType:'blob'});
      const url=window.URL.createObjectURL(response.data);
      const anchor=document.createElement('a');
      anchor.href=url;
      anchor.download=resultPdfFileName(data.assessment);
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(()=>window.URL.revokeObjectURL(url),1000);
    }catch(error){
      const responseData=error.response?.data;
      if(responseData instanceof Blob){
        const text=await responseData.text();
        try{setMessage({type:'error',text:JSON.parse(text).message||appError(error)});}
        catch{setMessage({type:'error',text:text||appError(error)});}
      }else setMessage({type:'error',text:appError(error)});
    }finally{setDownloading(false);}
  };
  const isValidMark=(mark,totalMarks)=>mark!==null&&mark!==''&&Number.isFinite(Number(mark))&&Number(mark)>=0&&Number(mark)<=Number(totalMarks);
  const enteredCount=data?.students.filter(student=>isValidMark(student.obtained_marks,data.assessment.total_marks)).length||0;
  const remainingCount=data?data.students.length-enteredCount:0;
  const filteredStudents=data?.students.filter(student=>`${student.roll_number} ${student.name}`.toLowerCase().includes(search.trim().toLowerCase()))||[];
  const uploadableAssessments=adminView?assessments:assessments.filter(item=>Number(item.active_student_count)>Number(item.entered_result_count));
  const classOptions=[...new Map(uploadableAssessments.map(item=>[String(item.class_id),{id:item.class_id,name:item.class_name}])).values()];
  const subjectNameCounts={};
  uploadableAssessments.forEach(item=>{subjectNameCounts[item.subject_name]=(subjectNameCounts[item.subject_name]||0)+1;});
  const subjectOptions=[...new Map(uploadableAssessments.map(item=>[String(item.subject_id),{id:item.subject_id,name:subjectNameCounts[item.subject_name]>1?`${item.subject_name} — ${item.class_name}`:item.subject_name}])).values()];
  const filteredAssessments=uploadableAssessments.filter(item=>
    (!classFilter||String(item.class_id)===classFilter)&&
    (!subjectFilter||String(item.subject_id)===subjectFilter)
  );
  const selectedAssessment=assessments.find(item=>String(item.id)===String(assessmentId));
  const selectedResultsComplete=!!selectedAssessment&&Number(selectedAssessment.active_student_count)>0&&Number(selectedAssessment.entered_result_count)>=Number(selectedAssessment.active_student_count);
  return <>
    {adminView?<div className="welcome-row"><div><span>Management</span><h1>Results Entry</h1><p>Enter and save student marks for a selected test</p></div>{data?.students.length>0&&<button type="button" className="primary my-results-header-download" onClick={downloadSelectedResults} disabled={downloading}><Download size={17}/>{downloading?'Preparing PDF...':'Download PDF'}</button>}</div>:<PageHeader title="Upload Results" subtitle="Enter and save student marks for a selected test"/>}
    {message&&<div className={`alert ${message.type}`} role="status">{message.text}</div>}
    <section className="result-selection-panel">
      <div className="result-selection-intro">
        <span>RESULT ENTRY</span>
        <h2>Select a test</h2>
        <p>Choose the class and subject first, then select the test to enter student marks.</p>
      </div>
      <div className="result-selection-fields">
        <label className="result-selection-field"><span><i>01</i>Class</span><select aria-label="Filter results entry by class" value={classFilter} onChange={e=>{setClassFilter(e.target.value);setAssessmentId('');}}><option value="">All classes</option>{classOptions.map(item=><option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
        <label className="result-selection-field"><span><i>02</i>Subject</span><select aria-label="Filter results entry by subject" value={subjectFilter} onChange={e=>{setSubjectFilter(e.target.value);setAssessmentId('');}}><option value="">All subjects</option>{subjectOptions.map(item=><option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
        <label className="result-selection-field"><span><i>03</i>Test</span><select aria-label="Select test" value={assessmentId} onChange={e=>{setAssessmentId(e.target.value);setMessage(null);}}><option value="">Choose a test</option>{filteredAssessments.map(item=><option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
      </div>
    </section>
    {studentsLoading&&<div className="result-empty">Loading class roster and saved marks...</div>}
    {data&&<>
      <section className="result-assessment-card">
        <div className="result-assessment-info">
          <span className="result-card-eyebrow">Selected test</span>
          <div className="result-assessment-heading"><h2>{data.assessment.name}</h2></div>
        </div>
        <div className="my-result-meta-details result-entry-meta-details">
          <div><span>Class</span><strong>{data.assessment.class_name}</strong></div>
          <div><span>Subject</span><strong>{data.assessment.subject_name}</strong></div>
          {data.assessment.examination_date&&<div><span>Exam date</span><strong>{String(data.assessment.examination_date).slice(0,10)}</strong></div>}
        </div>
        <div className="result-total"><span>Total marks</span><strong>{Number(data.assessment.total_marks).toLocaleString()}</strong><small>Maximum score</small></div>
      </section>
      <div className="result-entry-summary">
        <div><span>Students</span><strong>{data.students.length}</strong></div>
        <div><span>Valid marks</span><strong>{enteredCount}</strong></div>
        <div><span>Remaining</span><strong>{remainingCount}</strong></div>
      </div>
      <section className="panel result-entry-panel">
        <div className="result-entry-head">
          <div><span>Students enrolled in this subject</span><h3>Enter student marks</h3></div>
          <div className="result-entry-tools">
            <label className="result-search"><Search size={16}/><input aria-label="Search students" type="search" placeholder="Search name or roll" value={search} onChange={e=>setSearch(e.target.value)}/></label>
          </div>
        </div>
        {!data.students.length?<div className="result-empty">No active students are enrolled in this test's subject.</div>:!filteredStudents.length?<div className="result-empty">No students match this search.</div>:<Table headers={['Roll','Student','Obtained marks','Percentage','Entry status',...(adminView?['WhatsApp']:[])]} rows={filteredStudents.map(student=>{
          const valid=isValidMark(student.obtained_marks,data.assessment.total_marks);
          const hasValue=student.obtained_marks!==null&&student.obtained_marks!=='';
          const percentage=valid?`${(100*Number(student.obtained_marks)/Number(data.assessment.total_marks)).toFixed(1)}%`:'—';
          const saveStatus=student._saveStatus||'pending';
          const statusLabel=saveStatus==='saving'?'Saving...':saveStatus==='saved'?'Saved':saveStatus==='failed'?'Failed':valid?'Ready':hasValue?'Invalid':'Required';
          const statusKind=saveStatus==='failed'||(hasValue&&!valid)?'invalid':saveStatus==='saved'||valid?'entered':'pending';
          return [student.roll_number,<div className="result-student-cell" key={`student-${student.id}`}><strong>{student.name}</strong><small>Student</small></div>,<input key={`mark-${student.id}`} className={`mark-input result-mark-input ${hasValue&&!valid?'invalid':''}`} aria-label={`Marks for ${student.name}`} type="text" inputMode="decimal" value={student.obtained_marks??''} disabled={!adminView&&selectedResultsComplete} onChange={e=>handleMarksChange(student.id,e.target.value)}/>,percentage,<span className={`result-entry-status ${statusKind}`} key={`status-${student.id}`}>{statusLabel}</span>,...(adminView?[resultWhatsAppButton(student,data.assessment,saveStatus==='saved')]:[])];
        })}/>}
      </section>
    </>}
  </>;
}
function TeacherMyResults({role='teacher'}){
  const [assessments,setAssessments]=useState([]);
  const [assessmentId,setAssessmentId]=useState('');
  const [classFilter,setClassFilter]=useState('');
  const [subjectFilter,setSubjectFilter]=useState('');
  const [data,setData]=useState(null);
  const [message,setMessage]=useState('');
  const [downloading,setDownloading]=useState(false);
  useEffect(()=>{
    let active=true;
    api.get('/assessments').then(r=>{if(active)setAssessments(r.data);}).catch(e=>{if(active)setMessage(appError(e));});
    return ()=>{active=false;};
  },[]);
  useEffect(()=>{
    if(!assessmentId){setData(null);return;}
    let active=true;
    setData(null);setMessage('');
    api.get(`/results/${assessmentId}`).then(r=>{if(active)setData(r.data);}).catch(e=>{if(active)setMessage(appError(e));});
    return ()=>{active=false;};
  },[assessmentId]);
  const classOptions=[...new Map(assessments.filter(item=>!subjectFilter||String(item.subject_id)===subjectFilter).map(item=>[String(item.class_id),{id:item.class_id,name:item.class_name}])).values()];
  const subjectNameCounts={};
  assessments.forEach(item=>{subjectNameCounts[item.subject_name]=(subjectNameCounts[item.subject_name]||0)+1;});
  const subjectOptions=[...new Map(assessments.filter(item=>!classFilter||String(item.class_id)===classFilter).map(item=>[String(item.subject_id),{id:item.subject_id,name:subjectNameCounts[item.subject_name]>1?`${item.subject_name} — ${item.class_name}`:item.subject_name}])).values()];
  const filteredAssessments=assessments.filter(item=>
    (!classFilter||String(item.class_id)===classFilter)&&
    (!subjectFilter||String(item.subject_id)===subjectFilter)
  );
  const totalStudents=data?.students.length||0;
  const presentStudents=data?.students.filter(student=>Number(student.obtained_marks)>0).length||0;
  const absentStudents=totalStudents-presentStudents;
  const downloadResults=async()=>{
    if(!data||downloading)return;
    setMessage('');
    setDownloading(true);
    try{
      const response=await api.get(`/results/${data.assessment.id}/pdf`,{responseType:'blob'});
      const url=window.URL.createObjectURL(response.data);
      const anchor=document.createElement('a');
      anchor.href=url;
      anchor.download=resultPdfFileName(data.assessment);
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(()=>window.URL.revokeObjectURL(url),1000);
    }catch(error){
      const responseData=error.response?.data;
      if(responseData instanceof Blob){
        const text=await responseData.text();
        try{setMessage(JSON.parse(text).message||appError(error));}
        catch{setMessage(text||appError(error));}
      }else setMessage(appError(error));
    }finally{setDownloading(false);}
  };
  return <>
    <div className="welcome-row"><div><span>Management</span><h1>My Results</h1><p>View marks for tests in your assigned classes</p></div>{data&&<button type="button" className="primary my-results-header-download" onClick={downloadResults} disabled={downloading}><Download size={17}/>{downloading?'Preparing PDF...':'Download PDF'}</button>}</div>
    {message&&<div className="alert error">{message}</div>}
    <section className="result-selection-panel my-results-selection-panel">
      <div className="result-selection-intro">
        <span>RESULT FILTERS</span>
        <h2>Find your results</h2>
        <p>Choose a class, subject, and test to view the marks.</p>
      </div>
      <div className="result-selection-fields">
        <label className="result-selection-field"><span><i>01</i>Class</span><select aria-label="Filter results by class" value={classFilter} onChange={e=>{setClassFilter(e.target.value);setAssessmentId('');}}><option value="">All classes</option>{classOptions.map(item=><option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
        <label className="result-selection-field"><span><i>02</i>Subject</span><select aria-label="Filter results by subject" value={subjectFilter} onChange={e=>{setSubjectFilter(e.target.value);setAssessmentId('');}}><option value="">All subjects</option>{subjectOptions.map(item=><option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
        <label className="result-selection-field"><span><i>03</i>Test</span><select aria-label="Select test" value={assessmentId} onChange={e=>setAssessmentId(e.target.value)}><option value="">Select test</option>{filteredAssessments.map(item=><option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
      </div>
    </section>
    {data&&<section className="panel">
      <div className="my-result-meta">
        <div className="my-result-meta-heading"><span>Assessment results</span><h3>{data.assessment.name}</h3></div>
        <div className="my-result-meta-details">
          <div><span>Class</span><strong>{data.assessment.class_name}</strong></div>
          <div><span>Subject</span><strong>{data.assessment.subject_name}</strong></div>
          <div><span>Exam date</span><strong>{data.assessment.examination_date?String(data.assessment.examination_date).slice(0,10):'Not scheduled'}</strong></div>
          <div><span>Total marks</span><strong>{data.assessment.total_marks}</strong></div>
        </div>
      </div>
      <div className="result-entry-summary my-result-attendance-summary">
        <div><span>Total students</span><strong>{totalStudents}</strong></div>
        <div><span>Present</span><strong>{presentStudents}</strong></div>
        <div><span>Absent</span><strong>{absentStudents}</strong></div>
      </div>
      <Table headers={['Roll','Student','Marks Obtained','Total Marks','Percentage',...(role==='admin'?['WhatsApp']:[])]} rows={data.students.map(s=>{const t=Number(data.assessment.total_marks)||0;const o=Number(s.obtained_marks);return [s.roll_number,s.name,s.obtained_marks??'—',data.assessment.total_marks,o>0&&t>0?`${Math.round((o/t)*100)}%`:'—',...(role==='admin'?[resultWhatsAppButton(s,data.assessment)]:[])];})}/>
    </section>}
  </>;
}
function Profile({user,onUserUpdated}){
  const isTeacher=user.role==='teacher';
  const [profile,setProfile]=useState({name:user.name,email:user.email,active:true});
  const [assignments,setAssignments]=useState({classes:[],subjects:[]});
  const [loading,setLoading]=useState(isTeacher);
  const [saving,setSaving]=useState(false);
  const [editing,setEditing]=useState(false);
  const [error,setError]=useState('');
  const [formError,setFormError]=useState('');
  const [success,setSuccess]=useState('');
  const [form,setForm]=useState({name:'',father_name:'',phone:'',address:''});
  useEffect(()=>{
    if(!isTeacher)return;
    let mounted=true;
    setLoading(true);
    api.get('/teacher/profile')
      .then(({data})=>{if(mounted)setProfile(data);})
      .catch(requestError=>{if(mounted)setError(appError(requestError));})
      .finally(()=>{if(mounted)setLoading(false);});
    api.get('/teacher/assignments')
      .then(({data})=>{if(mounted)setAssignments(data);})
      .catch(requestError=>{if(mounted)setError(appError(requestError));});
    return()=>{mounted=false;};
  },[isTeacher]);
  const openEditor=()=>{
    setForm({
      name:profile.name||'',
      father_name:profile.father_name||'',
      phone:profile.phone||'',
      address:profile.address||''
    });
    setFormError('');
    setSuccess('');
    setEditing(true);
  };
  const saveProfile=async event=>{
    event.preventDefault();
    if(saving)return;
    setSaving(true);
    setFormError('');
    try{
      const {data}=await api.put('/teacher/profile',form);
      setProfile(data.profile);
      onUserUpdated({name:data.profile.name});
      setSuccess(data.message);
      setEditing(false);
    }catch(requestError){
      setFormError(appError(requestError));
    }finally{
      setSaving(false);
    }
  };
  const name=displayUserName(profile.name||user.name);
  const hasAssignment=assignments.classes.length>0||assignments.subjects.length>0;
  const statusLabel=hasAssignment?'Active':'Deactivated';
  const details=isTeacher?[
      ['Full Name',profile.name||user.name||'Not Provided'],
      ['Father / Guardian Name',profile.father_name||'Not Provided'],
      ['Phone Number',profile.phone||'Not Provided'],
      ['Email Address',profile.email||user.email||'Not Provided'],
      ['Residential Address',profile.address||'Not Provided'],
      ['Account Status',profile.active?'Active':'Inactive']
    ]:[
      ['Role',user.role],
      ['Email',profile.email||user.email||'—']
    ];
  return <>
    <div className="welcome-row">
      <div><span>Management</span><h1>My Profile</h1><p>Account information</p></div>
      {isTeacher&&<button type="button" className="primary" onClick={openEditor} disabled={loading}><Pencil size={17}/>Edit Profile</button>}
    </div>
    {error&&<div className="alert error">{error}</div>}
    {success&&<div className="alert success">{success}</div>}
    {loading?<section className="panel teacher-empty">Loading your profile...</section>:
      <section className="panel profile-card profile-details-card">
        <div className="profile-hero">
          <div className="profile-avatar">{name?.charAt(0)||'U'}</div>
          <div className="profile-hero-copy">
            <span className="profile-eyebrow">ACCOUNT PROFILE</span>
            <h2>{name}</h2>
            <p>{isTeacher?'Account profile and status':'Account information'}</p>
          </div>
          {isTeacher&&<div className="profile-hero-meta">
            <span className={`teacher-status ${hasAssignment?'active':'deactivated'}`}>{statusLabel}</span>
          </div>}
        </div>
        <div className="profile-section-heading">
          <div><h3>{isTeacher?'Personal information':'Account details'}</h3><p>{isTeacher?'Contact details associated with your account':'Your account sign-in information'}</p></div>
        </div>
        <ProfileInformationGrid rows={details}/>
      </section>}
    {editing&&<FormModal title="Edit My Profile" onClose={()=>setEditing(false)} onSubmit={saveProfile}>
      {formError&&<div className="alert error full-field">{formError}</div>}
      <label>Name<input value={form.name} onChange={event=>setForm(current=>({...current,name:event.target.value}))} maxLength={150} required/></label>
      <label>Father / guardian name<input value={form.father_name} onChange={event=>setForm(current=>({...current,father_name:event.target.value}))} maxLength={150}/></label>
      <label>Phone<input value={form.phone} onChange={event=>setForm(current=>({...current,phone:event.target.value}))} maxLength={30}/></label>
      <label className="full-field">Address<input value={form.address} onChange={event=>setForm(current=>({...current,address:event.target.value}))} maxLength={1000}/></label>
    </FormModal>}
    {!loading&&isTeacher&&<AccountSecurity email={profile.email} onAccountUpdated={email=>{
      setProfile(current=>({...current,email}));
      onUserUpdated({email});
    }}/>}
  </>;
}

function AccountSecurity({email,onAccountUpdated}){
  const [open,setOpen]=useState(false);
  const [saving,setSaving]=useState(false);
  const [error,setError]=useState('');
  const [success,setSuccess]=useState('');
  const [form,setForm]=useState({email:email||'',newPassword:'',confirmPassword:''});
  const openEditor=()=>{
    setForm({email:email||'',newPassword:'',confirmPassword:''});
    setError('');
    setSuccess('');
    setOpen(true);
  };
  const save=async event=>{
    event.preventDefault();
    if(form.newPassword!==form.confirmPassword){
      setError('New passwords do not match');
      return;
    }
    setSaving(true);
    setError('');
    try{
      const {data}=await api.put('/auth/account',{
        email:form.email.trim(),
        newPassword:form.newPassword
      });
      onAccountUpdated(data.email);
      setSuccess(data.message);
      setOpen(false);
    }catch(requestError){
      setError(appError(requestError));
    }finally{
      setSaving(false);
    }
  };
  return <>
    <section className="panel profile-card profile-details-card profile-security-card">
      <div className="profile-security-heading">
        <div className="profile-security-icon"><ShieldCheck size={20}/></div>
        <div className="profile-security-heading-copy">
          <span>ACCOUNT ACCESS</span>
          <h3>Login &amp; Security</h3>
          <p>Manage the email and password you use to sign in</p>
        </div>
      </div>
      <div className="profile-security-content">
        <div className="profile-security-email">
          <div className="profile-security-email-icon"><Mail size={17}/></div>
          <div><span>Sign-in email</span><strong>{email||'—'}</strong></div>
        </div>
        <button type="button" className="primary profile-security-button" onClick={openEditor}>
          <Key size={16}/>Update Login Details
        </button>
      </div>
      {success&&<div className="alert success" role="status">{success}</div>}
    </section>
    {open&&<div className="modal-backdrop"><form className="modal" onSubmit={save}>
      <div className="modal-head"><h3>Update Login Details</h3><button type="button" onClick={()=>setOpen(false)} disabled={saving}><X size={18}/></button></div>
      <div className="form-grid">
        {error&&<div className="full-field alert error" role="alert">{error}</div>}
        <label className="full-field">Email<input type="email" value={form.email} onChange={event=>setForm(current=>({...current,email:event.target.value}))} autoComplete="email" maxLength={150} required/></label>
        <PasswordInput label="New password" value={form.newPassword} onChange={event=>setForm(current=>({...current,newPassword:event.target.value}))} autoComplete="new-password"/>
        <PasswordInput label="Confirm new password" value={form.confirmPassword} onChange={event=>setForm(current=>({...current,confirmPassword:event.target.value}))} autoComplete="new-password"/>
      </div>
      <div className="modal-actions">
        <button type="button" className="secondary" onClick={()=>setOpen(false)} disabled={saving}>Cancel</button>
        <button className="primary" disabled={saving}>{saving?'Saving...':'Save login details'}</button>
      </div>
    </form></div>}
  </>;
}

function StudentDashboard(){
  const [profile,setProfile]=useState(null);
  const [attendance,setAttendance]=useState(null);
  const [results,setResults]=useState(null);
  const [error,setError]=useState('');
  useEffect(()=>{
    let active=true;
    Promise.all([api.get('/student/profile'),api.get('/student/attendance'),api.get('/student/results')])
      .then(([profileResponse,attendanceResponse,resultsResponse])=>{
        if(!active)return;
        setProfile(profileResponse.data);
        setAttendance(attendanceResponse.data);
        setResults(resultsResponse.data);
      })
      .catch(requestError=>{if(active)setError(appError(requestError));});
    return()=>{active=false;};
  },[]);
  if(error)return <div className="alert error" role="alert">{error}</div>;
  if(!profile||!attendance||!results)return <Loading/>;
  const cards=[
    ['Attendance',attendance.summary.total?`${attendance.summary.percentage}%`:'—',CalendarCheck,'green'],
    ['Present days',attendance.summary.present,Users,'blue'],
    ['Published tests',results.summary.tests,FileBarChart,'purple'],
    ['Average marks',results.summary.average!==null?`${results.summary.average}%`:'—',Award,'orange']
  ];
  const recentAttendance=attendance.records.slice(0,5);
  const latestResults=results.results.slice(0,5);
  return <>
    <div className="welcome-row"><div><span>Student Portal</span><h1>Welcome, {profile.name}</h1><p>Class {profile.class_name||'—'}{profile.section?` - ${profile.section}`:''} · Roll {profile.roll_number||'—'}</p></div></div>
    <div className="stat-grid student-stat-grid">
      {cards.map(([title,value,Icon,color])=><div className="stat-card" key={title}><div className={`stat-icon ${color}`}><Icon size={21}/></div><div><span>{title}</span><strong>{value}</strong></div></div>)}
    </div>
    <div className="dashboard-grid">
      <section className="panel">
        <div className="panel-head"><div><span>Attendance</span><h3>Recent days</h3></div></div>
        {recentAttendance.length?<Table headers={['Date','Status']} rows={recentAttendance.map(record=>[
          record.attendance_date,
          <span className={`student-status-chip ${record.status}`} key={record.attendance_date}>{record.status.charAt(0).toUpperCase()+record.status.slice(1)}</span>
        ])}/>:<div className="student-empty">No attendance has been marked yet.</div>}
      </section>
      <section className="panel">
        <div className="panel-head"><div><span>Results</span><h3>Latest published tests</h3></div></div>
        {latestResults.length?<Table headers={['Test','Marks']} rows={latestResults.map(result=>[
          <div className="result-student-cell" key={result.id}><strong>{result.assessment_name}</strong><small>{result.subject_name}</small></div>,
          <strong key={`marks-${result.id}`}>{Number(result.obtained_marks)}/{Number(result.total_marks)}</strong>
        ])}/>:<div className="student-empty">No published results yet.</div>}
      </section>
    </div>
  </>;
}

function StudentAttendance(){
  const [data,setData]=useState(null);
  const [month,setMonth]=useState('');
  const [error,setError]=useState('');
  const [loading,setLoading]=useState(true);
  const load=useCallback(async signal=>{
    setLoading(true);setError('');
    try{
      const {data:response}=await api.get('/student/attendance',{params:month?{month}:undefined,signal});
      if(!signal.aborted)setData(response);
    }catch(requestError){
      if(!axios.isCancel(requestError)){setData(null);setError(appError(requestError));}
    }finally{if(!signal.aborted)setLoading(false);}
  },[month]);
  useEffect(()=>{
    const controller=new AbortController();
    load(controller.signal);
    return()=>controller.abort();
  },[load]);
  const summary=data?.summary;
  const records=data?.records||[];
  return <>
    <div className="welcome-row"><div><span>Student Portal</span><h1>My Attendance</h1><p>{data?.student?`Attendance for ${data.student.name} · Roll ${data.student.roll_number||'—'}`:'Your attendance record'}</p></div>
      <label className="student-month-filter"><span>Month</span><input type="month" aria-label="Filter attendance by month" value={month} onChange={e=>setMonth(e.target.value)}/></label>
    </div>
    {error&&<div className="alert error" role="alert">{error}</div>}
    {loading&&!data?<Loading/>:<>
      <div className="attendance-summary student-attendance-summary">
        {[['Total marked',summary?.total??0,'total'],['Present',summary?.present??0,'present'],['Absent',summary?.absent??0,'absent'],['Leave',summary?.leave??0,'leave'],['Present %',summary?.percentage!==null&&summary?.percentage!==undefined?`${summary.percentage}%`:'—','unmarked']].map(([label,value,tone])=><div className={`attendance-stat ${tone}`} key={tone}><span>{label}</span><strong>{value}</strong></div>)}
      </div>
      <section className="panel attendance-panel">
        <div className="attendance-table-head">
          <div><span>My record</span><h3>{month?`Attendance for ${month}`:'All attendance'}</h3></div>
          <div className="attendance-roster-tools"><span>{records.length} day{records.length===1?'':'s'}</span></div>
        </div>
        {!records.length?<div className="attendance-empty">No attendance records{month?' for this month':''} yet.</div>
          :<Table headers={['Date','Status']} rows={records.map(record=>[
            record.attendance_date,
            <span className={`student-status-chip ${record.status}`} key={record.attendance_date}>{record.status.charAt(0).toUpperCase()+record.status.slice(1)}</span>
          ])}/>}
      </section>
    </>}
  </>;
}

function StudentFees(){
  const [data,setData]=useState(null);
  const [error,setError]=useState('');
  const [loading,setLoading]=useState(true);
  useEffect(()=>{
    let active=true;
    api.get('/student/fees')
      .then(response=>{if(active)setData(response.data);})
      .catch(requestError=>{if(active)setError(appError(requestError));})
      .finally(()=>{if(active)setLoading(false);});
    return()=>{active=false;};
  },[]);
  if(error)return <div className="alert error" role="alert">{error}</div>;
  if(loading&&!data)return <Loading/>;
  const money=value=>`PKR ${Number(value||0).toLocaleString()}`;
  const formatDate=value=>value?new Date(`${String(value).slice(0,10)}T00:00:00`).toLocaleDateString(undefined,{day:'2-digit',month:'short',year:'numeric'}):'—';
  const payments=data?.payments||[];
  const cards=[
    ['Monthly fee',money(data?.monthly_fee),WalletCards,'blue'],
    ['Paid this month',money(data?.paid_this_month),CircleDollarSign,'green'],
    ['Pending this month',money(data?.pending_this_month),TrendingDown,'orange'],
    ['Total paid',money(data?.total_paid),Award,'purple']
  ];
  return <>
    <div className="welcome-row"><div><span>Student Portal</span><h1>My Fees</h1><p>Payments made and dues for the current month</p></div></div>
    <div className="stat-grid student-stat-grid">
      {cards.map(([title,value,Icon,color])=><div className="stat-card" key={title}><div className={`stat-icon ${color}`}><Icon size={21}/></div><div><span>{title}</span><strong>{value}</strong></div></div>)}
    </div>
    <section className="panel">
      <div className="panel-head"><div><span>Payments</span><h3>Payment history</h3></div><span>{payments.length} payment{payments.length===1?'':'s'}{data?.last_payment_date?` · Last on ${formatDate(data.last_payment_date)}`:''}</span></div>
      {payments.length?<Table headers={['Payment date','For month','Amount','Method','Receipt']} rows={payments.map((payment,index)=>[
        formatDate(payment.payment_date),
        payment.month||'—',
        <strong key={`fee-amount-${index}`}>{money(payment.amount)}</strong>,
        payment.payment_method||'—',
        payment.receipt_number||'—'
      ])}/>:<div className="student-empty">No fee payments recorded yet.</div>}
    </section>
  </>;
}

function StudentResults(){
  const [data,setData]=useState(null);
  const [error,setError]=useState('');
  const [loading,setLoading]=useState(true);
  useEffect(()=>{
    let active=true;
    api.get('/student/results')
      .then(response=>{if(active)setData(response.data);})
      .catch(requestError=>{if(active)setError(appError(requestError));})
      .finally(()=>{if(active)setLoading(false);});
    return()=>{active=false;};
  },[]);
  if(error)return <div className="alert error" role="alert">{error}</div>;
  if(loading&&!data)return <Loading/>;
  const summary=data?.summary;
  const results=data?.results||[];
  return <>
    <div className="welcome-row"><div><span>Student Portal</span><h1>My Results</h1><p>{data?.student?`Published test results for ${data.student.name} · Roll ${data.student.roll_number||'—'}`:'Your published test results'}</p></div></div>
    <div className="stat-grid student-stat-grid">
      {[['Tests taken',summary?.tests??0,ClipboardList,'blue'],['Average',summary?.average!==null&&summary?.average!==undefined?`${summary.average}%`:'—',TrendingUp,'green'],['Highest',summary?.highest!==null&&summary?.highest!==undefined?`${summary.highest}%`:'—',Award,'purple'],['Lowest',summary?.lowest!==null&&summary?.lowest!==undefined?`${summary.lowest}%`:'—',TrendingDown,'orange']].map(([title,value,Icon,color])=><div className="stat-card" key={title}><div className={`stat-icon ${color}`}><Icon size={21}/></div><div><span>{title}</span><strong>{value}</strong></div></div>)}
    </div>
    <section className="panel result-entry-panel">
      <div className="result-entry-head"><div><span>Published results</span><h3>Subject-wise marks</h3></div><div className="result-entry-tools"><span>{results.length} test{results.length===1?'':'s'}</span></div></div>
      {!results.length?<div className="result-empty">No published results yet. Results appear here once your teachers publish them.</div>
        :<Table headers={['Subject','Test','Exam Date','Marks','Total','Percentage']} rows={results.map(result=>[
          <strong key={`subject-${result.id}`}>{result.subject_name}</strong>,
          <div className="result-student-cell" key={`test-${result.id}`}><strong>{result.assessment_name}</strong><small>Uploaded {result.uploaded_at||'—'}</small></div>,
          result.examination_date||'Not scheduled',
          <strong key={`marks-${result.id}`}>{Number(result.obtained_marks)}</strong>,
          Number(result.total_marks),
          <span className={`student-percentage-chip ${result.percentage>=50?'pass':'low'}`} key={`pct-${result.id}`}>{result.percentage}%</span>
        ])}/>}
    </section>
  </>;
}

function StudentProfile({user,onUserUpdated}){
  const [profile,setProfile]=useState(null);
  const [loading,setLoading]=useState(true);
  const [error,setError]=useState('');
  const [editing,setEditing]=useState(false);
  const [editForm,setEditForm]=useState({name:'',father_name:'',address:''});
  const [editError,setEditError]=useState('');
  const [saved,setSaved]=useState('');
  useEffect(()=>{
    let active=true;
    api.get('/student/profile')
      .then(response=>{if(active)setProfile(response.data);})
      .catch(requestError=>{if(active)setError(appError(requestError));})
      .finally(()=>{if(active)setLoading(false);});
    return()=>{active=false;};
  },[]);
  if(error)return <div className="alert error" role="alert">{error}</div>;
  if(loading&&!profile)return <Loading/>;
  const name=displayUserName(profile?.name||user.name);
  const subjects=profile?.subjects||[];
  const formatDate=value=>{
    if(!value)return '—';
    const date=new Date(`${String(value).slice(0,10)}T00:00:00`);
    return Number.isNaN(date.getTime())?'—':date.toLocaleDateString(undefined,{day:'2-digit',month:'short',year:'numeric'});
  };
  const joinedOn=profile?.class_joined_on||(profile?.admission_date?String(profile.admission_date).slice(0,10):null);
  const hasAssignment=subjects.length>0;
  const statusLabel=hasAssignment?'Active':'Deactivated';
  const personalDetails=[
    ['Serial number',profile?.serial_number],
    ['Roll number',profile?.roll_number],
    ['Registration number',profile?.registration_number],
    ['Student name',profile?.name],
    ['Father / guardian name',profile?.father_name],
    ['Guardian phone',profile?.guardian_phone],
    ['Student phone',profile?.student_phone],
    ['Email',profile?.email||user.email],
    ['Date of birth',formatDate(profile?.date_of_birth)],
    ['Gender',profile?.gender],
    ['Class',`${profile?.class_name||'—'}${profile?.section?` - ${profile.section}`:''}`],
    ['Subjects',subjects.length?subjects.map(subject=>subject.name).join(', '):'—'],
    ['Admission date',formatDate(profile?.admission_date)],
    ['Joined current class',formatDate(joinedOn)],
    ['Address',profile?.address],
    ['Monthly fee',profile?.monthly_fee===null||profile?.monthly_fee===undefined?'—':`PKR ${Number(profile.monthly_fee).toLocaleString()}`],
    ['Status',profile?.status?`${profile.status.charAt(0).toUpperCase()}${profile.status.slice(1)}`:'—']
  ];
  const openEdit=()=>{
    setSaved('');setEditError('');
    setEditForm({
      name:profile?.name||'',
      father_name:profile?.father_name||'',
      address:profile?.address||''
    });
    setEditing(true);
  };
  const saveProfile=async e=>{
    e.preventDefault();
    try{
      const response=await api.put('/student/profile',editForm);
      setSaved(response.data.message||'Profile updated successfully');
      setEditError('');
      setEditing(false);
      const refreshed=await api.get('/student/profile');
      setProfile(refreshed.data);
      onUserUpdated({name:editForm.name});
    }catch(requestError){setEditError(appError(requestError));}
  };
  return <>
    <div className="welcome-row">
      <div><span>Student Portal</span><h1>My Profile</h1><p>Your class, courses, and account details</p></div>
      <button type="button" className="primary" onClick={openEdit}><Pencil size={17}/>Edit Profile</button>
    </div>
    {saved&&<div className="alert success" role="status">{saved}</div>}
    <section className="panel profile-card profile-details-card">
      <div className="profile-hero">
        <div className="profile-avatar">{name?.charAt(0)||'S'}</div>
        <div className="profile-hero-copy">
          <span className="profile-eyebrow">STUDENT PROFILE</span>
          <h2>{name}</h2>
          <p>{`Class ${profile?.class_name||'—'}${profile?.section?` · Section ${profile.section}`:''} · Roll ${profile?.roll_number||'—'}`}</p>
        </div>
        <div className="profile-hero-meta">
          <span className={`student-status ${hasAssignment?'active':'deactivated'}`}>{statusLabel}</span>
          <div className="profile-hero-meta-item"><span>ENROLLED SINCE</span><strong>{formatDate(joinedOn)}</strong></div>
        </div>
      </div>
      <div className="profile-section-heading"><div><h3>Class & courses</h3><p>Subjects you are enrolled in with the date you joined</p></div><span className="profile-course-count">{subjects.length} course{subjects.length===1?'':'s'}</span></div>
      <div className="profile-academic-grid">
        <div className="profile-class-card">
          <div className="profile-course-icon"><GraduationCap size={20}/></div>
          <div className="profile-course-copy"><span>CLASS</span><strong>{profile?.class_name||'—'}{profile?.section?` · ${profile.section}`:''}</strong><small>Enrolled since {formatDate(joinedOn)}</small></div>
        </div>
        {subjects.map(subject=>(
          <div className="profile-course-card" key={subject.id}>
            <div className="profile-course-icon"><BookOpen size={18}/></div>
            <div className="profile-course-copy"><strong>{subject.name}</strong><span>{subject.code||'Course'}</span><small>Joined {formatDate(joinedOn)}</small></div>
          </div>
        ))}
      </div>
      {!subjects.length&&<div className="student-empty">No courses assigned yet.</div>}
    </section>
    <section className="panel profile-card profile-details-card">
      <div className="profile-section-heading">
        <div><h3>Personal information</h3><p>Complete student profile and academic details</p></div>
      </div>
      <ProfileInformationGrid rows={personalDetails}/>
    </section>
    <AccountSecurity email={profile?.email} onAccountUpdated={email=>{
      setProfile(current=>({...current,email}));
      onUserUpdated({email});
    }}/>
    {editing&&<FormModal title="Edit profile" onClose={()=>setEditing(false)} onSubmit={saveProfile}>
      {editError&&<div className="full-field alert error" role="alert">{editError}</div>}
      <label>Name<input value={editForm.name} onChange={e=>setEditForm({...editForm,name:e.target.value})} required maxLength={150}/></label>
      <label>Father / guardian<input value={editForm.father_name} onChange={e=>setEditForm({...editForm,father_name:e.target.value})} maxLength={150}/></label>
      <label className="full-field">Address<textarea value={editForm.address} onChange={e=>setEditForm({...editForm,address:e.target.value})} rows={3} maxLength={1000}/></label>
    </FormModal>}
  </>;
}

function PageHeader({title,subtitle,action,onAction}){
  return <div className="welcome-row"><div><span>Management</span><h1>{title}</h1><p>{subtitle}</p></div>{action&&<button className="primary" onClick={onAction}><Plus size={17}/>{action}</button>}</div>;
}

export default App;

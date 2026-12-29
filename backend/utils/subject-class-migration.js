/**
 * Class-scoped subject migration.
 *
 * Historically one subject row (for example "English") could be linked to many
 * classes through class_subjects, so a teacher assigned that subject could see
 * every linked class. This migration makes each subject belong to exactly one
 * class:
 *
 *   1. adds subjects.class_id (column, index, foreign key) when missing
 *   2. splits subjects linked to several classes into one subject row per class,
 *      re-pointing class links, student enrollments, tests, and teacher access
 *   3. merges duplicate subjects that already exist for the same class
 *   4. repairs cross-class student and test references
 *   5. keeps class_subjects as a mirror of subjects.class_id
 *   6. enforces UNIQUE (class_id, name)
 *
 * The migration is idempotent and never deletes student, teacher, assessment,
 * or result data: teacher access is preserved by copying each teacher's
 * assignment to the per-class subject copies, which the admin can then narrow.
 */

async function ensureClassIdColumn(db) {
  const [columns] = await db.execute("SHOW COLUMNS FROM subjects LIKE 'class_id'");
  if (columns.length) return;
  await db.execute('ALTER TABLE subjects ADD COLUMN class_id INT NULL AFTER active');
  await db.execute('ALTER TABLE subjects ADD KEY idx_subjects_class (class_id)');
  await db.execute('ALTER TABLE subjects ADD CONSTRAINT fk_subjects_class FOREIGN KEY (class_id) REFERENCES classes(id)');
}

async function findOrCreateSubjectInClass(db, classId, name, templateSubjectId) {
  const [existing] = await db.execute(
    'SELECT id FROM subjects WHERE class_id=? AND LOWER(TRIM(name))=LOWER(TRIM(?)) ORDER BY id LIMIT 1',
    [classId, name]
  );
  if (existing.length) return existing[0].id;
  let template = { code: null, maximum_marks: 100, active: 1 };
  if (templateSubjectId) {
    const [rows] = await db.execute('SELECT code,maximum_marks,active FROM subjects WHERE id=? LIMIT 1', [templateSubjectId]);
    if (rows.length) template = rows[0];
  }
  const [inserted] = await db.execute(
    'INSERT INTO subjects(name,code,maximum_marks,active,class_id) VALUES (?,?,?,?,?)',
    [name, template.code, template.maximum_marks, template.active ? 1 : 0, classId]
  );
  return inserted.insertId;
}

/** Give one class its own copy of a shared subject, preserving all links. */
async function copySubjectIntoClass(db, subjectId, name, classId) {
  const targetId = await findOrCreateSubjectInClass(db, classId, name, subjectId);

  // class link moves to the class's own subject row
  await db.execute('DELETE FROM class_subjects WHERE subject_id=? AND class_id=?', [subjectId, classId]);
  await db.execute('INSERT IGNORE INTO class_subjects(class_id,subject_id) VALUES (?,?)', [classId, targetId]);

  // students of that class follow the class's subject row
  await db.execute(
    `INSERT IGNORE INTO student_subjects(student_id,subject_id)
     SELECT ss.student_id, ? FROM student_subjects ss
     JOIN students st ON st.id=ss.student_id
     WHERE ss.subject_id=? AND st.class_id=?`,
    [targetId, subjectId, classId]
  );
  await db.execute(
    `DELETE ss FROM student_subjects ss JOIN students st ON st.id=ss.student_id
     WHERE ss.subject_id=? AND st.class_id=?`,
    [subjectId, classId]
  );

  // tests created for that class follow the class's subject row
  await db.execute('UPDATE assessments SET subject_id=? WHERE subject_id=? AND class_id=?', [targetId, subjectId, classId]);

  // teachers keep exactly the access they had, now expressed per class
  await db.execute(
    `INSERT IGNORE INTO teacher_subject_assignments(teacher_id,subject_id)
     SELECT teacher_id, ? FROM teacher_subject_assignments WHERE subject_id=?`,
    [targetId, subjectId]
  );
  return targetId;
}

async function splitSharedSubjects(db) {
  const [links] = await db.execute(`
    SELECT cs.subject_id, cs.class_id, s.name, s.class_id AS current_class_id
    FROM class_subjects cs
    JOIN subjects s ON s.id=cs.subject_id
    ORDER BY cs.subject_id, cs.class_id`);
  const bySubject = new Map();
  for (const link of links) {
    if (!bySubject.has(link.subject_id)) bySubject.set(link.subject_id, []);
    bySubject.get(link.subject_id).push(link);
  }
  let copies = 0;
  for (const [subjectId, subjectLinks] of bySubject) {
    const name = subjectLinks[0].name;
    let ownerId = subjectLinks[0].current_class_id;
    if (!ownerId) {
      ownerId = subjectLinks[0].class_id;
      await db.execute('UPDATE subjects SET class_id=? WHERE id=? AND class_id IS NULL', [ownerId, subjectId]);
    }
    for (const link of subjectLinks) {
      if (Number(link.class_id) === Number(ownerId)) continue;
      await copySubjectIntoClass(db, subjectId, name, link.class_id);
      copies += 1;
    }
  }
  return copies;
}

/** Merge subjects that already share the same class and name (keeps the oldest). */
async function dedupeSubjectsPerClass(db) {
  const [duplicates] = await db.execute(`
    SELECT class_id, GROUP_CONCAT(id ORDER BY id) ids
    FROM subjects
    WHERE class_id IS NOT NULL
    GROUP BY class_id, LOWER(TRIM(name))
    HAVING COUNT(*) > 1`);
  let merged = 0;
  for (const row of duplicates) {
    const ids = String(row.ids).split(',').map(Number);
    const keep = ids[0];
    for (const drop of ids.slice(1)) {
      await db.execute('UPDATE class_subjects SET subject_id=? WHERE subject_id=? AND class_id=?', [keep, drop, row.class_id]);
      await db.execute('INSERT IGNORE INTO student_subjects(student_id,subject_id) SELECT student_id, ? FROM student_subjects WHERE subject_id=?', [keep, drop]);
      await db.execute('DELETE FROM student_subjects WHERE subject_id=?', [drop]);
      await db.execute('UPDATE assessments SET subject_id=? WHERE subject_id=?', [keep, drop]);
      await db.execute('INSERT IGNORE INTO teacher_subject_assignments(teacher_id,subject_id) SELECT teacher_id, ? FROM teacher_subject_assignments WHERE subject_id=?', [keep, drop]);
      await db.execute('DELETE FROM teacher_subject_assignments WHERE subject_id=?', [drop]);
      await db.execute('DELETE FROM class_subjects WHERE subject_id=?', [drop]);
      await db.execute('DELETE FROM subjects WHERE id=?', [drop]);
      merged += 1;
    }
  }
  return merged;
}

/** Tests whose subject now belongs to another class are moved to the class's own subject. */
async function repairAssessmentSubjects(db) {
  const [rows] = await db.execute(`
    SELECT a.id, a.class_id, s.name AS subject_name, s.id AS subject_id
    FROM assessments a
    JOIN subjects s ON s.id=a.subject_id
    WHERE s.class_id IS NOT NULL AND a.class_id<>s.class_id`);
  for (const row of rows) {
    const targetId = await findOrCreateSubjectInClass(db, row.class_id, row.subject_name, row.subject_id);
    await db.execute('UPDATE assessments SET subject_id=? WHERE id=?', [targetId, row.id]);
  }
  return rows.length;
}

/** Student enrollments are moved to the subject of the student's own class. */
async function repairStudentSubjects(db) {
  const [rows] = await db.execute(`
    SELECT ss.student_id, ss.subject_id, s.name AS subject_name, st.class_id AS student_class_id
    FROM student_subjects ss
    JOIN subjects s ON s.id=ss.subject_id
    JOIN students st ON st.id=ss.student_id
    WHERE s.class_id IS NOT NULL AND st.class_id IS NOT NULL AND st.class_id<>s.class_id`);
  for (const row of rows) {
    const targetId = await findOrCreateSubjectInClass(db, row.student_class_id, row.subject_name, row.subject_id);
    await db.execute('INSERT IGNORE INTO student_subjects(student_id,subject_id) VALUES (?,?)', [row.student_id, targetId]);
    await db.execute('DELETE FROM student_subjects WHERE student_id=? AND subject_id=?', [row.student_id, row.subject_id]);
  }
  return rows.length;
}

/** class_subjects mirrors subjects.class_id so legacy joins stay correct. */
async function mirrorClassSubjects(db) {
  await db.execute(
    `DELETE cs FROM class_subjects cs
     JOIN subjects s ON s.id=cs.subject_id
     WHERE s.class_id IS NOT NULL AND cs.class_id<>s.class_id`
  );
  await db.execute(
    'INSERT IGNORE INTO class_subjects(class_id,subject_id) SELECT class_id,id FROM subjects WHERE class_id IS NOT NULL'
  );
}

async function ensureSubjectIndexes(db) {
  const [indexes] = await db.execute('SHOW INDEX FROM subjects');
  const indexNames = [...new Set(indexes.map(row => row.Key_name))];
  if (indexNames.includes('uq_subject_name_code')) {
    await db.execute('DROP INDEX uq_subject_name_code ON subjects');
  }
  if (!indexNames.includes('uq_subject_class_name')) {
    await db.execute('ALTER TABLE subjects ADD UNIQUE KEY uq_subject_class_name (class_id, name)');
  }
}

async function migrateClassScopedSubjects(db) {
  // The mysql2 pool has no transaction methods; use a dedicated connection
  // when the caller passes the pool (server startup) instead of a connection.
  const connection = typeof db.beginTransaction === 'function' ? db : await db.getConnection();
  const ownsConnection = connection !== db;
  try {
    await ensureClassIdColumn(connection);
    await connection.beginTransaction();
    try {
      const copies = await splitSharedSubjects(connection);
      const merged = await dedupeSubjectsPerClass(connection);
      const movedAssessments = await repairAssessmentSubjects(connection);
      const movedEnrollments = await repairStudentSubjects(connection);
      await mirrorClassSubjects(connection);
      await connection.commit();
      if (copies || merged || movedAssessments || movedEnrollments) {
        console.log(
          `Class-scoped subjects: ${copies} subject cop${copies === 1 ? 'y' : 'ies'} created, ` +
          `${merged} duplicate(s) merged, ${movedAssessments} test(s) and ${movedEnrollments} enrollment(s) re-homed`
        );
      }
    } catch (error) {
      await connection.rollback();
      throw error;
    }
    try {
      await ensureSubjectIndexes(connection);
    } catch (error) {
      // The application also enforces one subject name per class; never block
      // startup when the database already disagrees with the new unique key.
      console.error('Class-scoped subject index migration failed:', error.message);
    }
  } finally {
    if (ownsConnection) connection.release();
  }
}

module.exports = { migrateClassScopedSubjects };

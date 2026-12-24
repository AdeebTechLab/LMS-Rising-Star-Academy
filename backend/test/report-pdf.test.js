const assert = require('node:assert/strict');
const { Writable } = require('node:stream');
const test = require('node:test');
const { validReportDateRange, sendPdfReport } = require('../utils/report-pdf');

test('validates ISO date ranges including leap days and ordering', () => {
  assert.equal(validReportDateRange('2024-02-29','2024-03-01'),true);
  assert.equal(validReportDateRange('2023-02-29','2023-03-01'),false);
  assert.equal(validReportDateRange('2024-03-02','2024-03-01'),false);
  assert.equal(validReportDateRange('not-a-date','2024-03-01'),false);
});

test('creates a valid multi-page PDF with attachment headers', async () => {
  const chunks=[];
  const headers={};
  const response=new Writable({
    write(chunk,encoding,callback){chunks.push(chunk);callback();}
  });
  response.setHeader=(name,value)=>{headers[name]=value;};
  const finished=new Promise((resolve,reject)=>{
    response.once('finish',resolve);
    response.once('error',reject);
  });
  sendPdfReport(response,{
    title:'Class Attendance Report',
    subtitle:'Class 8 | 2026-01-01 to 2026-01-31',
    headers:['Roll','Student','Present'],
    rows:Array.from({length:80},(_,index)=>[String(index+1),`Student ${index+1}`,index%2?'Present':'Absent']),
    filename:'class-attendance.pdf'
  });
  await finished;
  const pdf=Buffer.concat(chunks);
  const pdfText=pdf.toString('latin1');
  assert.equal(pdf.subarray(0,5).toString('ascii'),'%PDF-');
  assert.equal(headers['Content-Type'],'application/pdf');
  assert.equal(headers['Content-Disposition'],'attachment; filename="class-attendance.pdf"');
  assert.ok((pdfText.match(/\/Type \/Page\b/g)||[]).length>1);
});

const PDFDocument = require('pdfkit');

function validReportDateRange(from,to) {
  const isDate=value=>{
    if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const date=new Date(`${value}T00:00:00Z`);
    return !Number.isNaN(date.getTime())&&date.toISOString().slice(0,10)===value;
  };
  return isDate(from)&&isDate(to)&&from<=to;
}

function sendPdfReport(res,{title,subtitle,headers,rows,filename,widths}) {
  const doc=new PDFDocument({size:'A4',layout:'landscape',margin:36});
  const margin=36;
  const tableWidth=doc.page.width-margin*2;
  const ratios=Array.isArray(widths)&&widths.length===headers.length?widths:headers.map(()=>1);
  const ratioTotal=ratios.reduce((sum,value)=>sum+Number(value||1),0)||headers.length;
  const columnWidths=ratios.map(value=>tableWidth*Number(value||1)/ratioTotal);
  const fontSize=headers.length>12?6.5:headers.length>9?7:8;
  const cellPad=headers.length>10?3:6;
  let y=0;
  res.setHeader('Content-Type','application/pdf');
  res.setHeader('Content-Disposition',`attachment; filename="${filename}"`);
  doc.pipe(res);
  const drawPageHeader=()=>{
    y=36;
    doc.font('Helvetica-Bold').fontSize(18).fillColor('#172a52').text(title,margin,y,{width:tableWidth});
    const subtitleY=y+25;
    doc.font('Helvetica').fontSize(9).fillColor('#667085');
    const subtitleHeight=doc.heightOfString(subtitle,{width:tableWidth});
    doc.text(subtitle,margin,subtitleY,{width:tableWidth});
    const generatedY=subtitleY+subtitleHeight+5;
    doc.fontSize(8).text(`Generated: ${new Date().toLocaleString()}`,margin,generatedY,{width:tableWidth});
    y=generatedY+14;
    doc.font('Helvetica-Bold').fontSize(fontSize).fillColor('#172a52');
    const headerHeight=Math.max(24,...headers.map((header,index)=>doc.heightOfString(String(header??''),{width:Math.max(8,columnWidths[index]-cellPad*2)})+12));
    doc.rect(margin,y,tableWidth,headerHeight).fill('#edf2ff');
    doc.font('Helvetica-Bold').fontSize(fontSize).fillColor('#172a52');
    let headerX=margin;
    headers.forEach((header,index)=>{doc.text(String(header??''),headerX+cellPad,y+6,{width:Math.max(8,columnWidths[index]-cellPad*2)});headerX+=columnWidths[index];});
    y+=headerHeight;
  };
  doc.on('pageAdded',drawPageHeader);
  drawPageHeader();
  if(!rows.length){
    doc.font('Helvetica').fontSize(10).fillColor('#667085').text('No records found.',margin+6,y+10);
  }else{
    rows.forEach((row,rowIndex)=>{
      const values=row.map(value=>String(value??'—'));
      doc.font('Helvetica').fontSize(fontSize);
      const rowHeight=Math.max(22,...values.map((value,index)=>doc.heightOfString(value,{width:Math.max(8,columnWidths[index]-cellPad*2)})+8));
      if(y+rowHeight>doc.page.height-margin) doc.addPage();
      if(rowIndex%2===1) doc.rect(margin,y,tableWidth,rowHeight).fill('#f8fafc');
      doc.font('Helvetica').fontSize(fontSize).fillColor('#344054');
      let cellX=margin;
      values.forEach((value,index)=>{doc.text(value,cellX+cellPad,y+5,{width:Math.max(8,columnWidths[index]-cellPad*2)});cellX+=columnWidths[index];});
      y+=rowHeight;
      doc.moveTo(margin,y).lineTo(margin+tableWidth,y).lineWidth(.4).strokeColor('#e4e7ec').stroke();
    });
  }
  doc.end();
}

function sendAssessmentResultsPdf(res,{assessment,students,teacher,filename}) {
  const doc=new PDFDocument({size:'A4',layout:'portrait',margin:36});
  const margin=36;
  const tableWidth=doc.page.width-margin*2;
  const headers=['Roll','Student','Marks Obtained','Total Marks','Percentage'];
  const columnWidths=[.12,.34,.20,.18,.16].map(ratio=>tableWidth*ratio);
  const totalStudents=students.length;
  const presentStudents=students.filter(student=>Number(student.obtained_marks)>0).length;
  const absentStudents=totalStudents-presentStudents;
  let y=margin;
  res.setHeader('Content-Type','application/pdf');
  res.setHeader('Content-Disposition',`attachment; filename="${filename}"`);
  doc.pipe(res);

  doc.font('Helvetica-Bold').fontSize(22).fillColor('#172a52').text('LMS Rising Star Academy',margin,y,{width:tableWidth,align:'center'});
  y+=32;
  if(teacher){
    doc.roundedRect(margin,y,tableWidth,46,8).fillAndStroke('#edf2ff','#dbe4ff');
    doc.font('Helvetica-Bold').fontSize(8).fillColor('#3157d5').text('Results uploaded by',margin+12,y+8,{width:180});
    doc.font('Helvetica-Bold').fontSize(10).fillColor('#172a52').text(teacher.name,margin+12,y+23,{width:230});
    const contactDetails=[
      teacher.phone?`Phone: ${teacher.phone}`:'',
      teacher.email?`Email: ${teacher.email}`:''
    ].filter(Boolean).join('  |  ');
    if(contactDetails) doc.font('Helvetica').fontSize(8).fillColor('#475467').text(contactDetails,margin+250,y+18,{width:tableWidth-262,align:'right'});
    y+=55;
  }

  doc.roundedRect(margin,y,tableWidth,88,10).fillAndStroke('#f7f9ff','#e4e7ec');
  doc.font('Helvetica-Bold').fontSize(9).fillColor('#667085').text('Assessment results',margin+14,y+13,{width:145});
  doc.font('Helvetica-Bold').fontSize(16).fillColor('#172a52').text(assessment.name,margin+14,y+31,{width:145});

  const details=[
    ['Class',assessment.class_name],
    ['Subject',assessment.subject_name],
    ['Exam date',assessment.examination_date?String(assessment.examination_date).slice(0,10):'Not scheduled'],
    ['Total marks',assessment.total_marks]
  ];
  const detailGap=7;
  const detailStart=margin+171;
  const detailWidth=(tableWidth-171-detailGap*3)/4;
  details.forEach(([label,value],index)=>{
    const x=detailStart+index*(detailWidth+detailGap);
    doc.roundedRect(x,y+15,detailWidth,58,7).fillAndStroke('#fff','#e4e7ec');
    doc.font('Helvetica').fontSize(7).fillColor('#667085').text(label,x+9,y+24,{width:detailWidth-18});
    doc.font('Helvetica-Bold').fontSize(9).fillColor('#172a52').text(String(value??'—'),x+9,y+40,{width:detailWidth-18});
  });
  y+=100;

  const summaryGap=10;
  const summaryWidth=(tableWidth-summaryGap*2)/3;
  [['Total students',totalStudents],['Present',presentStudents],['Absent',absentStudents]].forEach(([label,value],index)=>{
    const x=margin+index*(summaryWidth+summaryGap);
    doc.roundedRect(x,y,summaryWidth,45,8).fillAndStroke('#fff','#e4e7ec');
    doc.font('Helvetica-Bold').fontSize(8).fillColor('#475467').text(label,x+12,y+16,{width:summaryWidth-50});
    doc.font('Helvetica-Bold').fontSize(15).fillColor('#172a52').text(String(value),x+summaryWidth-42,y+13,{width:30,align:'right'});
  });
  y+=59;

  const drawTableHeader=()=>{
    let x=margin;
    doc.rect(margin,y,tableWidth,25).fill('#edf2ff');
    doc.font('Helvetica-Bold').fontSize(8).fillColor('#172a52');
    headers.forEach((header,index)=>{
      doc.text(header,x+7,y+8,{width:columnWidths[index]-14});
      x+=columnWidths[index];
    });
    y+=25;
  };
  drawTableHeader();
  doc.on('pageAdded',()=>{
    y=margin;
    doc.font('Helvetica-Bold').fontSize(12).fillColor('#172a52').text('LMS Rising Star Academy',margin,y,{width:tableWidth});
    doc.font('Helvetica').fontSize(8).fillColor('#667085').text(`Assessment results · ${assessment.name}`,margin,y+17,{width:tableWidth});
    y+=34;
    drawTableHeader();
  });

  if(!students.length){
    doc.font('Helvetica').fontSize(10).fillColor('#667085').text('No records found.',margin+7,y+10);
  }else{
    students.forEach((student,index)=>{
      const obtained=Number(student.obtained_marks);
      const totalMarks=Number(assessment.total_marks)||0;
      const percentage=Number.isFinite(obtained)&&obtained>0&&totalMarks>0?`${Math.round((obtained/totalMarks)*100)}%`:'—';
      const values=[
        student.roll_number,
        student.name,
        student.obtained_marks??'—',
        assessment.total_marks,
        percentage
      ].map(value=>String(value??'—'));
      doc.font('Helvetica').fontSize(9);
      const rowHeight=Math.max(27,...values.map((value,column)=>doc.heightOfString(value,{width:columnWidths[column]-14})+10));
      if(y+rowHeight>doc.page.height-margin) doc.addPage();
      if(index%2===1) doc.rect(margin,y,tableWidth,rowHeight).fill('#f8fafc');
      let x=margin;
      values.forEach((value,column)=>{
        const cellColor=column===4?(value==='—'?'#b9384e':'#168963'):'#344054';
        doc.font('Helvetica').fontSize(9).fillColor(cellColor).text(value,x+7,y+7,{width:columnWidths[column]-14});
        x+=columnWidths[column];
      });
      y+=rowHeight;
      doc.moveTo(margin,y).lineTo(margin+tableWidth,y).lineWidth(.4).strokeColor('#e4e7ec').stroke();
    });
  }
  doc.end();
}

module.exports = { validReportDateRange, sendPdfReport, sendAssessmentResultsPdf };

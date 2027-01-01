const fs = require('node:fs');
const path = require('node:path');
const PDFDocument = require('pdfkit');

const ACADEMY_LOGO_PATH = [
  path.join(__dirname, '..', 'assets', 'logo.png'),
  path.join(__dirname, '..', '..', 'frontend', 'public', 'logo.png')
].find(candidate => fs.existsSync(candidate)) || null;

function validReportDateRange(from,to) {
  const isDate=value=>{
    if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const date=new Date(`${value}T00:00:00Z`);
    return !Number.isNaN(date.getTime())&&date.toISOString().slice(0,10)===value;
  };
  return isDate(from)&&isDate(to)&&from<=to;
}

function sendPdfReport(res,{title,subtitle,fields,summary,footer,headers,rows,filename,widths,layout}) {
  const doc=new PDFDocument({size:'A4',layout:layout==='portrait'?'portrait':'landscape',margin:36});
  const margin=36;
  const tableWidth=doc.page.width-margin*2;
  const ratios=Array.isArray(widths)&&widths.length===headers.length?widths:headers.map(()=>1);
  const ratioTotal=ratios.reduce((sum,value)=>sum+Number(value||1),0)||headers.length;
  const columnWidths=ratios.map(value=>tableWidth*Number(value||1)/ratioTotal);
  const fontSize=headers.length>12?6.5:headers.length>9?7:8;
  const cellPad=headers.length>10?3:6;
  const statusColIndex=headers.findIndex(header=>/^(status|result)$/i.test(String(header??'').trim()));
  let y=0;
  let pageNumber=0;
  res.setHeader('Content-Type','application/pdf');
  res.setHeader('Content-Disposition',`attachment; filename="${filename}"`);
  doc.pipe(res);
  const drawTableHeader=()=>{
    doc.font('Helvetica-Bold').fontSize(fontSize).fillColor('#172a52');
    const headerHeight=Math.max(24,...headers.map((header,index)=>doc.heightOfString(String(header??''),{width:Math.max(8,columnWidths[index]-cellPad*2)})+12));
    doc.rect(margin,y,tableWidth,headerHeight).fill('#edf2ff');
    doc.font('Helvetica-Bold').fontSize(fontSize).fillColor('#172a52');
    let headerX=margin;
    headers.forEach((header,index)=>{doc.text(String(header??''),headerX+cellPad,y+6,{width:Math.max(8,columnWidths[index]-cellPad*2)});headerX+=columnWidths[index];});
    y+=headerHeight;
  };
  const drawPageHeader=()=>{
    pageNumber+=1;
    y=28;
    if(pageNumber===1){
      const logoSize=54;
      const headerHeight=62;
      doc.roundedRect(margin,y,tableWidth,headerHeight,8).fillAndStroke('#f4f7ff','#dbe4ff');
      if(ACADEMY_LOGO_PATH){
        try{doc.image(ACADEMY_LOGO_PATH,margin+12,y+4,{fit:[logoSize,logoSize],align:'center',valign:'center'});}
        catch{/* ignore unreadable logo */}
      }
      const textX=ACADEMY_LOGO_PATH?margin+logoSize+24:margin+16;
      const textWidth=tableWidth-(ACADEMY_LOGO_PATH?logoSize+36:32);
      doc.font('Times-Bold').fontSize(22).fillColor('#172a52').text('Rising Star School & Academy',textX,y+11,{width:textWidth,align:'center'});
      doc.font('Helvetica-Bold').fontSize(12).fillColor('#3157d5').text(title,textX,y+39,{width:textWidth,align:'center'});
      y+=headerHeight+10;
      if(subtitle){
        doc.font('Helvetica').fontSize(9).fillColor('#667085');
        const subtitleHeight=doc.heightOfString(subtitle,{width:tableWidth});
        doc.text(subtitle,margin,y,{width:tableWidth});
        y+=subtitleHeight+4;
      }
      if(Array.isArray(fields)&&fields.length){
        const fieldGap=8;
        const fieldWidth=(tableWidth-fieldGap*(fields.length-1))/fields.length;
        const fieldLines=fields.map(field=>doc.heightOfString(String(field.value??'—'),{width:fieldWidth-16}));
        const fieldBoxHeight=Math.max(40,...fieldLines.map(height=>height+26));
        if(y+fieldBoxHeight>doc.page.height-margin) doc.addPage();
        doc.roundedRect(margin,y,tableWidth,fieldBoxHeight,7).fillAndStroke('#fff','#dbe4ff');
        fields.forEach((field,index)=>{
          const fieldX=margin+index*(fieldWidth+fieldGap);
          if(index>0) doc.moveTo(fieldX-fieldGap/2,y+7).lineTo(fieldX-fieldGap/2,y+fieldBoxHeight-7).lineWidth(.5).strokeColor('#e4e7ec').stroke();
          doc.font('Helvetica-Bold').fontSize(7.5).fillColor('#3157d5').text(String(field.label??'').toUpperCase(),fieldX+8,y+8,{width:fieldWidth-16});
          doc.font('Helvetica-Bold').fontSize(11).fillColor('#172a52').text(String(field.value??'—'),fieldX+8,y+22,{width:fieldWidth-16});
        });
        y+=fieldBoxHeight+8;
      }
    }else{
      if(ACADEMY_LOGO_PATH){
        try{doc.image(ACADEMY_LOGO_PATH,margin,y,{fit:[24,24]});}
        catch{/* ignore unreadable logo */}
      }
      const compactX=ACADEMY_LOGO_PATH?margin+32:margin;
      doc.font('Times-Bold').fontSize(13).fillColor('#172a52').text('Rising Star School & Academy',compactX,y+1,{width:tableWidth-(compactX-margin)});
      doc.font('Helvetica').fontSize(8).fillColor('#667085').text(title,compactX,y+16,{width:tableWidth-(compactX-margin)});
      y+=30;
    }
    drawTableHeader();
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
      const isFailRow=statusColIndex>=0&&values[statusColIndex]==='Fail';
      const isStatusRow=values[0].trim().toLowerCase()==='status';
      if(isFailRow) doc.rect(margin,y,tableWidth,rowHeight).fill('#feeef1');
      else if(rowIndex%2===1) doc.rect(margin,y,tableWidth,rowHeight).fill('#f8fafc');
      let cellX=margin;
      values.forEach((value,index)=>{
        const isPassFail=(index===statusColIndex||isStatusRow)&&(value==='Pass'||value==='Fail');
        if(isPassFail){
          doc.font('Helvetica-Bold').fontSize(fontSize).fillColor(value==='Pass'?'#168963':'#b9384e');
        }else{
          doc.font('Helvetica').fontSize(fontSize).fillColor('#344054');
        }
        doc.text(value,cellX+cellPad,y+5,{width:Math.max(8,columnWidths[index]-cellPad*2)});
        cellX+=columnWidths[index];
      });
      y+=rowHeight;
      doc.moveTo(margin,y).lineTo(margin+tableWidth,y).lineWidth(.4).strokeColor('#e4e7ec').stroke();
    });
  }
  if(summary&&rows.length){
    const summaryEntries=[
      ['Total Marks',summary.total],
      ['Percentage',summary.percentage],
      ['Status',summary.status]
    ];
    const summaryHeight=44;
    if(y+summaryHeight>doc.page.height-margin) doc.addPage();
    y+=8;
    doc.roundedRect(margin,y,tableWidth,summaryHeight,7).fillAndStroke('#f4f7ff','#dbe4ff');
    const summaryCellWidth=tableWidth/summaryEntries.length;
    summaryEntries.forEach(([label,value],index)=>{
      const cellX=margin+index*summaryCellWidth;
      if(index>0) doc.moveTo(cellX,y+8).lineTo(cellX,y+summaryHeight-8).lineWidth(.5).strokeColor('#dbe4ff').stroke();
      doc.font('Helvetica-Bold').fontSize(7.5).fillColor('#3157d5').text(String(label).toUpperCase(),cellX+14,y+9,{width:summaryCellWidth-28});
      const isStatus=label==='Status';
      doc.font('Helvetica-Bold').fontSize(13)
        .fillColor(isStatus?(value==='Fail'?'#b9384e':value==='Pass'?'#168963':'#172a52'):'#172a52')
        .text(String(value??'—'),cellX+14,y+23,{width:summaryCellWidth-28});
    });
    y+=summaryHeight+14;
  }
  if(footer&&rows.length){
    const footerHeight=28;
    if(y+footerHeight>doc.page.height-margin) doc.addPage();
    const remarksWidth=tableWidth*0.52;
    const signatureX=margin+remarksWidth+12;
    const signatureWidth=tableWidth-remarksWidth-12;
    doc.font('Helvetica-Bold').fontSize(8).fillColor('#667085').text('REMARKS',margin,y,{width:remarksWidth});
    const remarksLabelWidth=doc.widthOfString('REMARKS');
    doc.font('Helvetica').fontSize(8).fillColor('#344054');
    const underscoreWidth=doc.widthOfString('_')||5;
    const remarksLineWidth=remarksWidth-remarksLabelWidth-8;
    doc.text('_'.repeat(Math.max(10,Math.floor(remarksLineWidth/underscoreWidth))),margin+remarksLabelWidth+8,y,{width:remarksLineWidth});
    doc.font('Helvetica-Bold').fontSize(8).fillColor('#667085').text('PARENT\'S SIGNATURE',signatureX,y,{width:signatureWidth});
    const signatureLabelWidth=doc.widthOfString('PARENT\'S SIGNATURE');
    doc.font('Helvetica').fontSize(8).fillColor('#344054');
    const signatureLineWidth=signatureWidth-signatureLabelWidth-8;
    doc.text('_'.repeat(Math.max(10,Math.floor(signatureLineWidth/underscoreWidth))),signatureX+signatureLabelWidth+8,y,{width:signatureLineWidth});
    y+=footerHeight;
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

  doc.font('Times-Bold').fontSize(22).fillColor('#172a52').text('Rising Star School & Academy',margin,y,{width:tableWidth,align:'center'});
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
    doc.font('Times-Bold').fontSize(12).fillColor('#172a52').text('Rising Star School & Academy',margin,y,{width:tableWidth});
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

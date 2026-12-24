const PDFDocument = require('pdfkit');

function validReportDateRange(from,to) {
  const isDate=value=>{
    if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const date=new Date(`${value}T00:00:00Z`);
    return !Number.isNaN(date.getTime())&&date.toISOString().slice(0,10)===value;
  };
  return isDate(from)&&isDate(to)&&from<=to;
}

function sendPdfReport(res,{title,subtitle,headers,rows,filename}) {
  const doc=new PDFDocument({size:'A4',layout:'landscape',margin:36});
  const margin=36;
  const tableWidth=doc.page.width-margin*2;
  const columnWidth=tableWidth/headers.length;
  let y=0;
  res.setHeader('Content-Type','application/pdf');
  res.setHeader('Content-Disposition',`attachment; filename="${filename}"`);
  doc.pipe(res);
  const drawPageHeader=()=>{
    y=36;
    doc.font('Helvetica-Bold').fontSize(18).fillColor('#172a52').text(title,margin,y,{width:tableWidth});
    doc.font('Helvetica').fontSize(9).fillColor('#667085').text(subtitle,margin,y+25,{width:tableWidth});
    doc.fontSize(8).text(`Generated: ${new Date().toLocaleString()}`,margin,y+42,{width:tableWidth});
    y=92;
    doc.rect(margin,y,tableWidth,24).fill('#edf2ff');
    doc.font('Helvetica-Bold').fontSize(8).fillColor('#172a52');
    headers.forEach((header,index)=>doc.text(header,margin+index*columnWidth+6,y+7,{width:columnWidth-12}));
    y+=24;
  };
  doc.on('pageAdded',drawPageHeader);
  drawPageHeader();
  if(!rows.length){
    doc.font('Helvetica').fontSize(10).fillColor('#667085').text('No records found.',margin+6,y+10);
  }else{
    rows.forEach((row,rowIndex)=>{
      const values=row.map(value=>String(value??'—'));
      doc.font('Helvetica').fontSize(8);
      const rowHeight=Math.max(24,...values.map((value,index)=>doc.heightOfString(value,{width:columnWidth-12})+8));
      if(y+rowHeight>doc.page.height-margin) doc.addPage();
      if(rowIndex%2===1) doc.rect(margin,y,tableWidth,rowHeight).fill('#f8fafc');
      doc.font('Helvetica').fontSize(8).fillColor('#344054');
      values.forEach((value,index)=>doc.text(value,margin+index*columnWidth+6,y+5,{width:columnWidth-12}));
      y+=rowHeight;
      doc.moveTo(margin,y).lineTo(margin+tableWidth,y).lineWidth(.4).strokeColor('#e4e7ec').stroke();
    });
  }
  doc.end();
}

module.exports = { validReportDateRange, sendPdfReport };

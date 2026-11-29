import ExcelJS from './exceljs.js';
const fail=(message,status=400)=>Object.assign(new Error(message),{status,code:'REPORT_EXPORT_INVALID'});
function primitive(value){
 if(value==null)return '';
 if(value instanceof Date){if(!Number.isFinite(value.getTime()))throw fail('Некорректная дата в отчёте');return value;}
 if(typeof value==='number'){if(!Number.isFinite(value))throw fail('Некорректное число в отчёте');return value;}
 if(typeof value==='boolean'||typeof value==='string')return value;
 throw fail('Некорректное значение в отчёте');
}
export function csvCell(value){
 const safe=primitive(value);let text=safe instanceof Date?safe.toISOString():String(safe);
 // Spreadsheet programs interpret even quoted text starting with a formula.
 // Actual numeric cells remain numeric; text and headers are neutralized.
 if(typeof safe==='string'&&/^[\s\u0000-\u001f]*[=+\-@]/u.test(text))text="'"+text;
 return '"'+text.replaceAll('"','""')+'"';
}
export async function buildReportFile({title,columns,rows,format}){
 if(!columns.length||rows.length>10000||(rows.length+1)*columns.length>100000)throw fail('Слишком большой отчёт. Уточните фильтры.',413);
 const values=rows.map(row=>columns.map(col=>primitive(row[col.key])));
 const bytes=values.reduce((sum,row)=>sum+row.reduce((n,value)=>n+Buffer.byteLength(String(value)),0),0);
 if(bytes>8*1024*1024)throw fail('Слишком большой отчёт. Уточните фильтры.',413);
 const fileName=title.replace(/[\\/:*?"<>|]/g,'_')+'.'+format;
 if(format==='csv')return{fileName,mimeType:'text/csv; charset=utf-8',content:Buffer.from('\uFEFF'+[columns.map(col=>csvCell(col.label)).join(';'),...values.map(row=>row.map(csvCell).join(';'))].join('\r\n')+'\r\n','utf8')};
 if(format!=='xlsx')throw fail('Выберите формат файла');
 const book=new ExcelJS.Workbook();book.creator='Склад Контур';const sheet=book.addWorksheet('Данные');
 sheet.columns=columns.map(col=>({header:col.label,key:col.key,width:Math.min(40,Math.max(14,col.label.length+2))}));
 for(const row of values){const added=sheet.addRow(row);row.forEach((value,index)=>{if(value instanceof Date)added.getCell(index+1).numFmt='dd.mm.yyyy hh:mm" UTC"';});}
 sheet.getRow(1).font={bold:true};sheet.views=[{state:'frozen',ySplit:1}];sheet.autoFilter={from:{row:1,column:1},to:{row:sheet.rowCount,column:columns.length}};
 return{fileName,mimeType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',content:Buffer.from(await book.xlsx.writeBuffer())};
}

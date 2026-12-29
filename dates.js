export const pad2=n=>String(n).padStart(2,'0');
export const isoLocal=d=>`${d.getFullYear()}-${pad2(d.getMonth()+1)}-${pad2(d.getDate())}`;
export const todayIso=()=>isoLocal(new Date());

const fmt = new Intl.NumberFormat("es-AR", { minimumFractionDigits:0, maximumFractionDigits:2 });
export const commissionMoney = v => v == null || !Number.isFinite(Number(v)) ? "—" : "$ " + fmt.format(Number(v));
export function commissionRuleLabel(rule) {
  if (!rule) return "Sin regla configurada";
  if (rule.kind === "disabled") return "Desactivada";
  if (rule.kind === "fixed") return commissionMoney(rule.rate) + " por boleto";
  if (rule.kind === "percent") return fmt.format(Number(rule.rate)) + "% de " + (rule.basis === "list" ? "tarifa de lista" : "precio final cobrado");
  return "Regla no reconocida";
}
export function commissionStateLabel(state) {
  return ({configured:"Calculada",disabled:"Desactivada",unconfigured:"Sin regla",offline_review:"Offline: revisar",attribution_review:"Revisar caja de origen",historic_unrecorded:"Histórico sin registro"})[state] || "Sin registro";
}
export const commissionTicketLabel = ticket => ticket?.amount != null ? commissionMoney(ticket.amount) + (ticket.state === "disabled" ? " · desactivada" : "") : commissionStateLabel(ticket?.state);
export function parseCommissionRule({kind,basis,rate,reason}) {
  const why = String(reason ?? "").trim();
  if (!["fixed","percent","disabled"].includes(kind)) return { error:"Elegí el tipo de comisión." };
  if (why.length<3||why.length>300) return { error:"Escribí un motivo de 3 a 300 caracteres." };
  if (kind === "disabled") return { kind, basis:null, rate:null, reason:why };
  const raw=String(rate??"").trim();
  if (!/^\d+(?:[.,]\d{1,2})?$/.test(raw)) return { error:"Ingresá un número sin separadores de miles, hasta dos decimales." };
  const value=Number(raw.replace(",","."));
  if (!Number.isFinite(value)||value<0||value>(kind==="percent"?100:10000000)) return { error:"El valor está fuera del rango permitido." };
  if (kind==="percent"&&!["list","net"].includes(basis)) return { error:"Elegí sobre qué precio se calcula el porcentaje." };
  return { kind,basis:kind==="percent"?basis:null,rate:value,reason:why };
}
export function commissionDetail(c) {
  if (!c || c.affects_cash !== false || !Array.isArray(c.issued) || !Array.isArray(c.reversals)) return null;
  if (![c.earned,c.reversed,c.net_accrued,c.unknown_issued,c.unknown_reversed].every(x=>x!=null&&x!==""&&Number.isFinite(Number(x)))) return null;
  return c;
}

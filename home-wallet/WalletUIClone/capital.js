// Hai chân ở hai hồ sơ Firefly, nhập một lần: Góp vốn vào tài sản chung (kind 'capital') và Chuyển nội bộ giữa Bích với Quỹ dự trữ (kind 'fund').
// Góp vốn: nhập một lần, ghi hai bút toán Góp vốn ở hai hồ sơ Firefly
// (chân "out" ở hồ sơ góp: chi từ tài khoản; chân "in" ở hồ sơ nhận: thu vào tài sản/quỹ). Hai chân nhận ra nhau qua external_id và ghi chú.
const TAG='WALLET_CAPITAL';
const markerPattern=new RegExp(`\\[${TAG}\\](\\{[^\\n]*\\})`);
const externalIdPattern=/^homewallet-(capital|fund)-([0-9a-f-]{36})-(out|in)$/;

const externalId=(pair,leg,kind='capital')=>`homewallet-${kind}-${pair}-${leg}`;
function parseExternalId(value){const match=String(value||'').match(externalIdPattern);return match?{kind:match[1],pair:match[2],leg:match[3]}:null}
function partnerExternalId(value){const parsed=parseExternalId(value);return parsed?externalId(parsed.pair,parsed.leg==='out'?'in':'out',parsed.kind):null}
const marker=info=>`[${TAG}]${JSON.stringify(info)}`;
function parseMarker(notes){const match=String(notes||'').match(markerPattern);if(!match)return null;try{return JSON.parse(match[1])}catch{return null}}

// Vàng/ngoại tệ cần số lượng và giá nên không nạp tiền trực tiếp; thẻ tín dụng không phải nơi góp.
// Ví tiền mặt (cashWalletAsset, vd. "cash bich") là ví trung chuyển nên không nhận góp; tài khoản ngân hàng thường (vd. quỹ khẩn cấp) thì nhận được.
const BLOCKED=new Set(['gold','forex','card','provision']);
const canGiveFrom=account=>account.active!==false&&!BLOCKED.has(account.group);
const canReceiveTo=account=>account.active!==false&&!BLOCKED.has(account.group)&&account.typeLabel!=='cashWalletAsset';

// Chuyển nội bộ Bích ↔ Quỹ dự trữ đi cả vào ví chuyển tiếp của quỹ; chỉ vàng/ngoại tệ (cần số lượng và giá), thẻ và tài khoản dự phòng bị chặn.
const canMoveFund=account=>account.active!==false&&!BLOCKED.has(account.group);

module.exports={canMoveFund,TAG,externalId,parseExternalId,partnerExternalId,marker,parseMarker,canGiveFrom,canReceiveTo};

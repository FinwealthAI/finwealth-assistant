'use strict';
// Vay nội bộ giữa hai hồ sơ Firefly cùng nhóm (nhập 1 lần, ghi 2 chân đồng bộ; tự động tạo tài khoản nợ liên kết hồ sơ ở 2 bên).
// Khi xem hồ sơ tổng hợp (Cả nhà, Tất cả...), công nợ giữa các thành viên trong cùng nhóm được loại trừ khỏi tổng tài sản/nợ và đối soát riêng.
const ACCOUNT_TAG='WALLET_LOAN_COUNTERPARTY';
const TXN_TAG='WALLET_INTERNAL_LOAN';
const INTERNAL_LOAN_FLAG='homewallet-internal-loan';
const accountMarkerPattern=new RegExp(`\\[${ACCOUNT_TAG}\\](\\{[^\\n]*\\})`);
const txnMarkerPattern=new RegExp(`\\[${TXN_TAG}\\](\\{[^\\n]*\\})`);
const externalIdPattern=/^homewallet-loan-([0-9a-f-]{36})-(out|in)$/;

const ACTIONS={
  lend:{mirror:'borrow',leg:'out',mirrorLeg:'in',type:'withdrawal',mirrorType:'deposit',category:'Cho vay',mirrorCategory:'Đi vay',direction:'credit',mirrorDirection:'debit',label:'Cho vay',mirrorLabel:'Đi vay'},
  borrow:{mirror:'lend',leg:'in',mirrorLeg:'out',type:'deposit',mirrorType:'withdrawal',category:'Đi vay',mirrorCategory:'Cho vay',direction:'debit',mirrorDirection:'credit',label:'Đi vay',mirrorLabel:'Cho vay'},
  collect:{mirror:'repay',leg:'in',mirrorLeg:'out',type:'deposit',mirrorType:'withdrawal',category:'Thu nợ',mirrorCategory:'Trả nợ',direction:'credit',mirrorDirection:'debit',label:'Thu nợ',mirrorLabel:'Trả nợ'},
  repay:{mirror:'collect',leg:'out',mirrorLeg:'in',type:'withdrawal',mirrorType:'deposit',category:'Trả nợ',mirrorCategory:'Thu nợ',direction:'debit',mirrorDirection:'credit',label:'Trả nợ',mirrorLabel:'Thu nợ'}
};

const BLOCKED_ASSET_GROUPS=new Set(['gold','securities','forex','realEstate','provision']);
const canLoanAsset=account=>Boolean(account&&account.active!==false&&account.type==='asset'&&!BLOCKED_ASSET_GROUPS.has(account.group));

const externalId=(pair,leg)=>`homewallet-loan-${pair}-${leg}`;
function parseExternalId(value){
  const match=String(value||'').match(externalIdPattern);
  return match?{kind:'loan',pair:match[1],leg:match[2]}:null;
}
function partnerExternalId(value){
  const parsed=parseExternalId(value);
  return parsed?externalId(parsed.pair,parsed.leg==='out'?'in':'out'):null;
}

const accountMarker=profileId=>`[${ACCOUNT_TAG}]${JSON.stringify({profileId:String(profileId)})}`;
function parseAccountMarker(notes){
  const match=String(notes||'').match(accountMarkerPattern);
  if(!match)return null;
  try{
    const parsed=JSON.parse(match[1]);
    return parsed&&parsed.profileId?{profileId:String(parsed.profileId)}:null;
  }catch{return null}
}
function appendAccountMarker(notes,profileId){
  const clean=String(notes||'').replace(accountMarkerPattern,'').trim();
  const mark=accountMarker(profileId);
  return clean?`${clean}\n${mark}`:mark;
}

const txnMarker=info=>`[${TXN_TAG}]${JSON.stringify(info)}`;
function parseTxnMarker(notes){
  const match=String(notes||'').match(txnMarkerPattern);
  if(!match)return null;
  try{
    const parsed=JSON.parse(match[1]);
    return parsed&&parsed.pair&&parsed.owner&&parsed.partner?parsed:null;
  }catch{return null}
}

const isInternalInGroup=(account,memberIds)=>Boolean(memberIds&&account?.counterpartyProfileId&&memberIds.has(String(account.counterpartyProfileId)));
const isInternalTxnInGroup=(txn,memberIds)=>{
  if(!memberIds)return false;
  const info=txn?.internalLoan||parseTxnMarker(txn?.notes);
  return Boolean(info&&memberIds.has(String(info.owner))&&memberIds.has(String(info.partner)));
};

function buildLegs({pair,uiType,amount,date,description,notes='',currentProfile,partnerProfile,localAccount,partnerAccount,localDebt,partnerDebt,origin='manual'}){
  const spec=ACTIONS[uiType];
  if(!spec)throw new Error('Loại giao dịch vay nội bộ không hợp lệ.');
  const userNotes=String(notes||'').trim();
  const desc=String(description||'').trim().slice(0,255);
  const localDesc=desc||`${spec.label} ${partnerProfile.label}`;
  const partnerDesc=desc||`${spec.mirrorLabel} ${currentProfile.label}`;
  const originTags=origin?[`homewallet-source:${origin}`]:[];

  const localMarker=txnMarker({pair,leg:spec.leg,action:uiType,owner:currentProfile.id,partner:partnerProfile.id});
  const partnerMarker=txnMarker({pair,leg:spec.mirrorLeg,action:spec.mirror,owner:partnerProfile.id,partner:currentProfile.id});

  const local={
    type:spec.type,
    date,
    amount:String(amount),
    description:localDesc,
    category_name:spec.category,
    source_id:String(spec.type==='withdrawal'?localAccount.id:localDebt.id),
    destination_id:String(spec.type==='withdrawal'?localDebt.id:localAccount.id),
    tags:[`wallet-ui:${uiType}`,INTERNAL_LOAN_FLAG,...originTags],
    external_id:externalId(pair,spec.leg),
    notes:[userNotes,localMarker].filter(Boolean).join('\n').slice(0,1000)
  };
  const partner={
    type:spec.mirrorType,
    date,
    amount:String(amount),
    description:partnerDesc,
    category_name:spec.mirrorCategory,
    source_id:String(spec.mirrorType==='withdrawal'?partnerAccount.id:partnerDebt.id),
    destination_id:String(spec.mirrorType==='withdrawal'?partnerDebt.id:partnerAccount.id),
    tags:[`wallet-ui:${spec.mirror}`,INTERNAL_LOAN_FLAG,...originTags],
    external_id:externalId(pair,spec.mirrorLeg),
    notes:[userNotes,partnerMarker].filter(Boolean).join('\n').slice(0,1000)
  };
  return {local,partner,spec};
}

// Đối soát công nợ nội bộ giữa các thành viên trong cùng một nhóm tổng hợp.
// Mỗi tài khoản nợ có profileId (hồ sơ sở hữu) và counterpartyProfileId (hồ sơ đối tác).
// Khi khớp: số dư bên cho vay (+X) + số dư bên đi vay (-X) = 0.
function reconcileGroupInternal(accounts,profileLabels=new Map()){
  const buckets=new Map();
  for(const item of accounts){
    const ownerId=String(item.profileId||''),partnerId=String(item.counterpartyProfileId||'');
    if(!ownerId||!partnerId||ownerId===partnerId)continue;
    const [a,b]=[ownerId,partnerId].sort();
    const key=`${a}:${b}`;
    let bucket=buckets.get(key);
    if(!bucket){
      bucket={a,b,aLabel:profileLabels.get(a)||'',bLabel:profileLabels.get(b)||'',aBal:0,bBal:0,aIds:[],bIds:[]};
      buckets.set(key,bucket);
    }
    const bal=Number(item.balance)||0;
    if(ownerId===a){
      bucket.aBal+=bal;
      bucket.aIds.push(String(item.id));
      if(!bucket.aLabel)bucket.aLabel=item.profileLabel||item.profileName||a;
    }else{
      bucket.bBal+=bal;
      bucket.bIds.push(String(item.id));
      if(!bucket.bLabel)bucket.bLabel=item.profileLabel||item.profileName||b;
    }
  }
  const pairs=[];
  for(const bucket of buckets.values()){
    if(Math.abs(bucket.aBal)<=0.5&&Math.abs(bucket.bBal)<=0.5)continue;
    const aIsLender=bucket.aBal>=bucket.bBal;
    const lenderProfileId=aIsLender?bucket.a:bucket.b;
    const borrowerProfileId=aIsLender?bucket.b:bucket.a;
    const lenderLabel=(aIsLender?bucket.aLabel:bucket.bLabel)||profileLabels.get(lenderProfileId)||lenderProfileId;
    const borrowerLabel=(aIsLender?bucket.bLabel:bucket.aLabel)||profileLabels.get(borrowerProfileId)||borrowerProfileId;
    const receivable=Math.round(aIsLender?bucket.aBal:bucket.bBal);
    const payable=Math.round(aIsLender?-bucket.bBal:-bucket.aBal);
    const diff=Math.round(bucket.aBal+bucket.bBal);
    const matched=Math.abs(diff)<=1;
    pairs.push({
      lenderProfileId,lenderLabel,
      borrowerProfileId,borrowerLabel,
      receivable,payable,diff,matched,
      amount:matched?Math.max(0,receivable,payable):Math.max(Math.abs(receivable),Math.abs(payable)),
      lenderAccountId:(aIsLender?bucket.aIds[0]:bucket.bIds[0])||null,
      borrowerAccountId:(aIsLender?bucket.bIds[0]:bucket.aIds[0])||null
    });
  }
  pairs.sort((x,y)=>y.amount-x.amount);
  const totalMatched=pairs.filter(item=>item.matched).reduce((sum,item)=>sum+item.amount,0);
  const unmatchedCount=pairs.filter(item=>!item.matched).length;
  return {pairs,totalMatched,unmatchedCount};
}

module.exports={
  ACCOUNT_TAG,TXN_TAG,INTERNAL_LOAN_FLAG,ACTIONS,
  canLoanAsset,externalId,parseExternalId,partnerExternalId,
  accountMarker,parseAccountMarker,appendAccountMarker,
  txnMarker,parseTxnMarker,
  isInternalInGroup,isInternalTxnInGroup,
  buildLegs,reconcileGroupInternal
};

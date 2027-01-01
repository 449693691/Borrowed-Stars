// Only repeat the caller's fixed revision and move. Confirmation never chooses a move.
export async function submitRecorded({submit,confirm,onStatus=()=>{}}){
  let lastError;
  for(let attempt=0;attempt<3;attempt++){
    try {
      const result=await submit();
      onStatus("recorded");
      return result;
    }catch(error){
      lastError=error;
      onStatus("pending_confirmation");
      let checked;
      try{checked=await confirm();}catch{}
      if(checked?.receipt?.status==="recorded"){
        onStatus("recorded");
        return {...checked,accepted_revision:checked.receipt.accepted_revision,replay:true,recovered:true};
      }
      const rejected=checked?.receipt?.status==="not_recorded";
      const terminal=error.status>=400&&error.status<500&&![408,429].includes(error.status);
      if(rejected&&(terminal||checked.revision!==checked.receipt.revision)){
        error.submission_status="not_recorded";onStatus("not_recorded");throw error;
      }
      if(attempt<2)await new Promise(resolve=>setTimeout(resolve,250*2**attempt));
    }
  }
  lastError.submission_status="pending_confirmation";
  throw lastError;
}

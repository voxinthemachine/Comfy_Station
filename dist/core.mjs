export function validateWorkflow(value){
 if(!value || typeof value!=='object' || Array.isArray(value)) throw new Error('Choose a ComfyUI API-format JSON object.');
 const graph=value.prompt && typeof value.prompt==='object'?value.prompt:value;
 if(Array.isArray(graph.nodes)) throw new Error('This is an editor workflow. In ComfyUI, export using Save (API Format), then import that JSON.');
 const entries=Object.entries(graph);
 if(!entries.length || entries.some(([,n])=>!n || typeof n.class_type!=='string' || !n.inputs || typeof n.inputs!=='object' || Array.isArray(n.inputs))) throw new Error('Every API node needs class_type and an inputs object. Export in API format from ComfyUI.');
 return graph;
}
export function normalizeEndpoint(input,pageProtocol='https:'){
 let u;try{u=new URL(input.trim())}catch{throw new Error('Enter a full endpoint URL, including https://.')}
 if(!['http:','https:'].includes(u.protocol)||u.username||u.password||u.search||u.hash)throw new Error('Use an HTTP(S) URL without credentials, query strings, or fragments.');
 if(pageProtocol==='https:'&&u.protocol==='http:')throw new Error('This hosted HTTPS app cannot use a plain HTTP endpoint. Open ComfyUI directly via your SSH tunnel, serve this app locally, or configure trusted HTTPS access. See Connections.');
 return u.href.replace(/\/$/,'');
}
export function classifyJob(history,queue,id){
 const h=history?.[id];
 if(h){if(h.status?.status_str==='error')return 'Failed';if(h.status?.completed===true || h.status?.status_str==='success')return 'Completed';}
 if((queue?.queue_running||[]).some(x=>x[1]===id))return 'Running';
 if((queue?.queue_pending||[]).some(x=>x[1]===id))return 'Queued';
 return 'Unknown';
}
export function outputImages(history,id){
 const outputs=history?.[id]?.outputs||{};
 return Object.values(outputs).flatMap(n=>Array.isArray(n.images)?n.images:[]).filter(x=>x.type==='output'&&typeof x.filename==='string');
}
export function safeFilename(value){return String(value).replace(/[\\/\x00-\x1f]/g,'_').slice(0,180)||'output.png'}

// Reject recognizable credentials rather than silently modifying workflow inputs.
export function checkPortable(value) {
 const json = JSON.stringify(value)
 if (/"(?:password|passwd|api[_-]?key|access[_-]?token|refresh[_-]?token|authorization|secret|token|cookie)"\s*:\s*"(?!")|https?:\/\/[^/"\s]+@|[?&](?:token|key|signature|x-amz-signature)=|Bearer\s+[\w.-]+|-----BEGIN [A-Z ]*PRIVATE KEY-----/i.test(json))
   throw Error('Remove credentials or signed links before saving, submitting or exporting.')
 return value
}

export function filterJobs(records,filter,query){
 const term=query.trim().toLowerCase()
 return records.filter(job=>{
  const active=['Queued','Running','Submitting'].includes(job.status)
  const matches=filter==='All'||(filter==='Active'?active:filter==='Unknown'?['Unknown','Submission unknown'].includes(job.status):job.status===filter)
  return matches&&(!term||[job.name,job.promptId,job.notes,job.dependencies,...(job.outputs||[]).map(o=>o.filename)].some(value=>typeof value==='string'&&value.toLowerCase().includes(term)))
 })
}

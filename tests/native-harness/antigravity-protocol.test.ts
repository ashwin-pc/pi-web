import {describe,it,expect} from 'vitest';
import {envelope,initializeResult,stopReason,bounded} from '../../examples/pi-web-harnesses/antigravity/protocol.js';
import {Projection} from '../../examples/pi-web-harnesses/antigravity/projection.js';
import {permission,selection} from '../../examples/pi-web-harnesses/antigravity/permissions.js';
describe('ACP1 consumed protocol',()=>{
  it.each([{kind:'text'},{kind:'thought'},{kind:'tool'}])('near-ceiling $kind prefix and every supported terminal stay within the unchanged whole-message budget',({kind})=>{
    for(const reason of ['end_turn','max_tokens','max_turn_requests','refusal','cancelled','transport_failure']){
      const projection=new Projection();projection.begin('boundary-execution','synthetic');
      const apply=(update:Record<string,unknown>)=>{
        const frame={jsonrpc:'2.0',method:'session/update',params:{sessionId:'synthetic-native',update}};
        expect(Buffer.byteLength(JSON.stringify(frame)+'\n')).toBeLessThanOrEqual(256*1024);
        return projection.update(update,'boundary-execution')!;
      };
      for(let i=0;i<4;i++)apply({sessionUpdate:'agent_thought_chunk',content:{type:'text',text:'p'.repeat(200000)}});
      if(kind==='text')apply({sessionUpdate:'agent_message_chunk',content:{type:'text',text:'valid'}});
      if(kind==='tool')apply({sessionUpdate:'tool_call',toolCallId:'boundary-tool',title:'Synthetic tool',status:'in_progress',rawInput:{payload:''}});
      const current=projection.messages.at(-1)!;
      const available=1024*1024-2048-Buffer.byteLength(JSON.stringify(current))-128;
      const payload='b'.repeat(kind==='text'?Math.floor(available/2):available);
      const last=apply(kind==='tool'
        ?{sessionUpdate:'tool_call_update',toolCallId:'boundary-tool',rawInput:{payload}}
        :{sessionUpdate:kind==='thought'?'agent_thought_chunk':'agent_message_chunk',content:{type:'text',text:payload}});
      const before=Buffer.byteLength(JSON.stringify(last));
      expect(before).toBeGreaterThan(1024*1024-2048-256);expect(before).toBeLessThanOrEqual(1024*1024-2048);
      const finished=projection.finish(reason)!;const after=Buffer.byteLength(JSON.stringify(finished));
      expect(after).toBeLessThanOrEqual(1024*1024);expect(after-before).toBeLessThanOrEqual(2048);expect(finished.stopReason).toBe(reason);
      expect(finished.status).toBe(reason==='cancelled'?'interrupted':reason==='end_turn'&&kind!=='tool'?'completed':'error');
      if(kind==='tool' && reason==='cancelled') {
        expect(finished).toMatchObject({ stopped: true, parts: [{ type: 'thinking', status: 'completed' }, { type: 'toolCall', status: 'cancelled' }] });
        expect(finished.errorMessage).toBeUndefined();
      } else if(kind==='tool') expect(finished.errorMessage).toBe('Native turn ended with unfinished tools');
    }
  });
  it('invalid escaped or oversized terminal metadata is atomic and a valid finish remains possible',()=>{
    const projection=new Projection();projection.begin('e','synthetic');projection.update({sessionUpdate:'agent_message_chunk',content:{type:'text',text:'last valid prefix'}},'e');
    const before=structuredClone(projection.messages);
    // 256 UTF8 bytes of control text would serialize to1536 escape bytes, but
    // none is an accepted native reason. No truncation turns it into success.
    for(const reason of ['\u0000'.repeat(256),'x'.repeat(257),'unknown_reason']){
      expect(()=>projection.finish(reason)).toThrow(/terminal metadata/);expect(projection.messages).toEqual(before);
    }
    expect(projection.finish('end_turn')).toMatchObject({text:'last valid prefix',stopReason:'end_turn',status:'completed'});
  });
  it('tool raw fields are owned and rejected first updates consume no canonical message or revision',()=>{
    const projection=new Projection();projection.begin('e','synthetic');const before=structuredClone(projection.messages);
    expect(()=>projection.update({sessionUpdate:'tool_call',toolCallId:'rejected',title:'Synthetic',status:'constructor'},'e')).toThrow(/status/);
    expect(projection.messages).toEqual(before);
    const args={nested:{value:'owned args'}};const output={nested:{value:'owned output'}};
    const message=projection.update({sessionUpdate:'tool_call',toolCallId:'owned',title:'Synthetic',status:'completed',rawInput:args,rawOutput:output},'e')!;
    expect(message.hostRevision?.sequence).toBe((before.at(-1)!.hostRevision?.sequence??0)+1);
    args.nested.value='foreign mutation';output.nested.value='foreign mutation';
    const tool=message.parts.at(-1);if(tool?.type!=='toolCall')throw new Error('Missing canonical tool');
    expect(tool.args).toEqual({nested:{value:'owned args'}});expect(tool.result?.details).toEqual({nested:{value:'owned output'}});
  });
  it.each([{kind:'text'},{kind:'tool'}])('regression: rejected whole-message overflow preserves committed snapshot ($kind)',({kind})=>{
    const projection=new Projection();projection.begin('e','synthetic bounded input');
    const nativeUpdate=(update:Record<string,unknown>)=>{
      const frame={jsonrpc:'2.0',method:'session/update',params:{sessionId:'synthetic-native',update}};
      expect(Buffer.byteLength(JSON.stringify(frame)+'\n')).toBeLessThanOrEqual(256*1024);
      expect(envelope(frame).method).toBe('session/update');
      return update;
    };
    // Every individual update is a valid bounded frame; retained thought text
    // supplies a valid ~875KiB prefix without duplicating answer text.
    for(let i=0;i<5;i++)projection.update(nativeUpdate({sessionUpdate:'agent_thought_chunk',content:{type:'text',text:'p'.repeat(175000)}}),'e');
    if(kind==='tool'){
      projection.update(nativeUpdate({sessionUpdate:'tool_call',toolCallId:'budget-tool',title:'committed title',status:'pending',rawInput:{value:'committed args'},content:[{type:'content',content:{type:'text',text:'committed result'}}]}),'e');
      projection.update(nativeUpdate({sessionUpdate:'tool_call_update',toolCallId:'budget-tool',status:'in_progress'}),'e');
    }else projection.update(nativeUpdate({sessionUpdate:'agent_message_chunk',content:{type:'text',text:'committed answer'}}),'e');
    const prefix=projection.messages.at(-1)!;
    expect(Buffer.byteLength(JSON.stringify(prefix))).toBeGreaterThan(800000);
    expect(Buffer.byteLength(JSON.stringify(prefix))).toBeLessThan(1024*1024);
    const before=structuredClone(projection.messages);
    const tools:unknown=Reflect.get(projection,'tools');if(!(tools instanceof Map))throw new Error('Expected owned projection tool map');
    const toolsBefore=structuredClone([...tools.entries()]);
    const overflow=kind==='text'
      ?nativeUpdate({sessionUpdate:'agent_message_chunk',content:{type:'text',text:'rejected'.repeat(15000)}})
      :nativeUpdate({sessionUpdate:'tool_call_update',toolCallId:'budget-tool',title:'rejected overflow title',status:'completed',rawInput:{value:'a'.repeat(120000)},content:[{type:'diff',path:'never-read.txt',oldText:'o'.repeat(30000),newText:'n'.repeat(30000)}]});
    expect(()=>projection.update(overflow,'e')).toThrow(/message limit/);
    // A bounded rejection may not commit text, title/status/args, result or
    // derived presentation. Failure retirement can change status only later.
    expect(projection.messages).toEqual(before);
    expect([...tools.entries()]).toEqual(toolsBefore);
    const continued=projection.update(nativeUpdate(kind==='text'
      ?{sessionUpdate:'agent_message_chunk',content:{type:'text',text:' valid suffix'}}
      :{sessionUpdate:'tool_call_update',toolCallId:'budget-tool',status:'in_progress'}),'e');
    expect(continued).toBeDefined();expect(Buffer.byteLength(JSON.stringify(continued))).toBeLessThan(1024*1024);
  });
  it('invalid tool patches are atomic and cannot overwrite earlier valid title/status/content',()=>{
    const p=new Projection();p.begin('e','synthetic');
    const message=p.update({sessionUpdate:'tool_call',toolCallId:'atomic-tool',title:'original',status:'in_progress',content:[{type:'content',content:{type:'text',text:'original content'}}]},'e')!;
    const before=structuredClone(message.parts);
    expect(()=>p.update({sessionUpdate:'tool_call_update',toolCallId:'atomic-tool',title:'must not appear',status:'constructor',content:[]},'e')).toThrow(/status/);
    expect(message.parts).toEqual(before);
    expect(()=>p.update({sessionUpdate:'tool_call_update',toolCallId:'atomic-tool',title:'must not appear',status:'completed',content:[{type:'terminal',terminalId:'never-execute'}]},'e')).toThrow(/Unsupported/);
    expect(message.parts).toEqual(before);
  });
  it.each([{replacement:[]},{replacement:[{type:'content',content:{type:'text',text:'replacement text'}}]}])('regression: explicit content replacement clears stale diff presentation ($replacement)',({replacement})=>{
    const p=new Projection();p.begin('e','synthetic');
    const first=p.update({sessionUpdate:'tool_call',toolCallId:'diff-tool',title:'Synthetic edit',status:'in_progress',content:[{type:'diff',path:'never-read.txt',oldText:'old',newText:'new'}]},'e')!;
    expect(first.parts.at(-1)).toMatchObject({presentation:{kind:'edit-diff',result:{path:'never-read.txt'}}});
    const omitted=p.update({sessionUpdate:'tool_call_update',toolCallId:'diff-tool',status:'completed'},'e')!;
    expect(omitted.parts.at(-1)).toMatchObject({presentation:{kind:'edit-diff',result:{path:'never-read.txt'}}});
    const replaced=p.update({sessionUpdate:'tool_call_update',toolCallId:'diff-tool',content:replacement},'e')!;
    const tool=replaced.parts.at(-1);if(tool?.type!=='toolCall')throw new Error('Missing canonical tool');
    expect(tool.presentation).toBeUndefined();
    expect(tool.result?.parts.map(part=>part.type==='text'?part.text:'image')).toEqual(replacement.length?['replacement text']:[]);
  });
  it('regression: multiple diffs retain full content without accidental last-diff presentation',()=>{
    const p=new Projection();p.begin('e','synthetic');
    const message=p.update({sessionUpdate:'tool_call',toolCallId:'multi-diff',title:'Synthetic edit',status:'completed',content:[{type:'diff',path:'first.txt',oldText:null,newText:'first'},{type:'diff',path:'second.txt',oldText:'old',newText:'second'}]},'e')!;
    const tool=message.parts.at(-1);if(tool?.type!=='toolCall')throw new Error('Missing canonical tool');
    expect(tool.result?.parts).toHaveLength(2);expect(tool.presentation).toBeUndefined();
    expect(JSON.stringify(tool.result?.parts)).toContain('first.txt');expect(JSON.stringify(tool.result?.parts)).toContain('second.txt');
  });
  it('accepts v1 only, not ACP2 insertion or state lifecycle',()=>{initializeResult({protocolVersion:1,agentCapabilities:{}});for(const version of [2,0,'1',null])expect(()=>initializeResult({protocolVersion:version,agentCapabilities:{}})).toThrow();expect(()=>stopReason({messageId:'v2'})).toThrow();expect(stopReason({stopReason:'end_turn'})).toBe('end_turn');});
  it('rejects ambiguous/batch/complex envelopes',()=>{expect(envelope({jsonrpc:'2.0',id:1,method:'session/request_permission',params:{}}).id).toBe(1);for(const v of [[],{}, {jsonrpc:'2.0',id:1,result:{},error:{}},{jsonrpc:'2.0',method:'x',result:{}}])expect(()=>envelope(v)).toThrow();let deep:unknown={};for(let i=0;i<30;i++)deep={deep};expect(()=>bounded(deep)).toThrow();});
  it('separates thought from reply, preserves native tools and replaces partial content',()=>{const p=new Projection();p.begin('local-execution','hello');p.update({sessionUpdate:'agent_thought_chunk',content:{type:'text',text:'synthetic thought'}},'local-execution');p.update({sessionUpdate:'agent_message_chunk',content:{type:'text',text:'answer'}},'local-execution');p.update({sessionUpdate:'tool_call',toolCallId:'native-tool',title:'Read',status:'in_progress',rawInput:{path:'never-read'},content:[{type:'content',content:{type:'text',text:'old'}}]},'local-execution');p.update({sessionUpdate:'tool_call_update',toolCallId:'native-tool',content:[{type:'content',content:{type:'text',text:'replacement'}}]},'local-execution');const m=p.finish('end_turn')!;expect(m.text).toBe('answer');expect(m.parts).toContainEqual(expect.objectContaining({type:'thinking',text:'synthetic thought'}));expect(m.parts?.at(-1)).toMatchObject({nativeItemId:'native-tool',toolName:'Read',status:'running',args:{path:'never-read'},result:{parts:[{type:'text',id:'result:0',text:'replacement'}]}});expect(m.status).toBe('error');expect(m.nativeExecutionId).toBeUndefined();expect(m.entryId).toBeUndefined();});
  it('rejects update-before-tool and remote content rather than reading or completing it',()=>{const p=new Projection();p.begin('e','x');expect(()=>p.update({sessionUpdate:'tool_call_update',toolCallId:'unknown'},'e')).toThrow();expect(()=>p.update({sessionUpdate:'agent_message_chunk',content:{type:'resource_link',uri:'file:///never-read'}},'e')).toThrow();});
  it('maps exact opaque offered permission IDs with local scope checks',()=>{const p=permission({sessionId:'native',toolCall:{title:'Synthetic permission'},options:[{optionId:'opaque-reject',name:'Reject',kind:'reject_once'}]},1,'web','native','execution',1000);const choice=p.request.choices![0]!.id;expect(selection(p,{id:p.request.id,sessionId:'web',choiceID:choice},'web','execution')).toBe('opaque-reject');for(const response of [{id:p.request.id,sessionId:'foreign',choiceID:choice},{id:p.request.id,sessionId:'web',choiceID:'opaque-reject'}])expect(selection(p,response,'web','execution')).toBe(false);expect(selection(p,{id:p.request.id,sessionId:'web',choiceID:choice},'web','stale')).toBe(false);});
});

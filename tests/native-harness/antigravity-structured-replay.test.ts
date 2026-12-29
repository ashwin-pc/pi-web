import {it,expect} from 'vitest';
import {createHash} from 'node:crypto';
import fixture from './fixtures/antigravity-completed-tools.json' with {type:'json'};
import {Projection} from '../../examples/pi-web-harnesses/antigravity/projection.js';
import {ReplayProjection,replayWitness,replayableUpdate,matchesReplayPrefix} from '../../examples/pi-web-harnesses/antigravity/replay.js';
const identity={harnessId:'antigravity',sessionId:'synthetic',cwd:'/synthetic'};
function replay(updates=fixture.replay){const p=new ReplayProjection();for(const u of updates)p.update(u);return p.finish().messages;}
it('matches installed terminal replay to live sequential tools without executing anything',()=>{
 const live=new Projection(); let turn=0;
 for(const u of fixture.live){if(u.sessionUpdate==='tool_call'){turn++;live.begin('turn'+turn,turn===1?'SYNTHETIC_TOOL_FIRST read':'SYNTHETIC_TOOL_FIRST approve');}live.update(u,'turn'+turn);if(u.sessionUpdate==='agent_message_chunk')live.finish('end_turn');}
 const messages=replay();expect(replayWitness(messages,identity)).toMatch(/^v2:/);expect(replayWitness(live.messages,identity)).toBe(replayWitness(messages,identity));
 expect(messages[3]!.parts[0]).toMatchObject({toolName:'run_command',status:'completed',result:{details:expect.anything()}});
});
it('admits only recognized bounded updates, rejecting annotations, unknown tools and extra fields',()=>{
 for(const u of fixture.live)expect(replayableUpdate(u)).toBe(true);
 const tool=fixture.replay.find(u=>u.sessionUpdate==='tool_call')!;
 for(const patch of [{name:'unknown'},{extra:true},{rawInput:{changed:true}},{locations:[{path:1}]}])expect(replayableUpdate({...tool,...patch})).toBe(false);
});
it('allows only complete appended turns and binds every terminal tool field',()=>{
 const messages=replay();const prior=replayWitness(messages.slice(0,2),identity)!;
 expect(matchesReplayPrefix(messages,identity,prior)).toBe(true);expect(matchesReplayPrefix(messages.slice(0,3),identity,prior)).toBe(false);
 const changed=structuredClone(messages);const p=changed[1]!.parts[0]!;if(p.type==='toolCall')p.args={wrong:true};expect(matchesReplayPrefix(changed,identity,prior)).toBe(false);
 const extra=structuredClone(messages.slice(0,2));extra[1]!.parts.push({type:'text',id:'extra',text:'extra'});expect(matchesReplayPrefix(extra,identity,prior)).toBe(false);
 expect(matchesReplayPrefix(messages,{...identity,sessionId:'foreign'},prior)).toBe(false);
});
it.each(['failed','pending','in_progress'])('never certifies %s terminal tools',status=>{
 const updates=structuredClone(fixture.replay);for(const u of updates)if(u.sessionUpdate==='tool_call')u.status=status;
 expect(()=>replay(updates)).toThrow();
});
it('preserves v1 text witness and permits a complete tool append after it',()=>{
 const p=new ReplayProjection();p.update({sessionUpdate:'user_message_chunk',content:{type:'text',text:'hello'}});p.update({sessionUpdate:'agent_message_chunk',content:{type:'text',text:'world'}});const before=p.finish().messages;
 const witness=replayWitness(before,identity)!;expect(witness).toBe('v1:'+createHash('sha256').update(JSON.stringify({version:1,...identity,messages:[{role:'user',parts:[{type:'text',text:'hello'}]},{role:'assistant',parts:[{type:'text',text:'world'}]}]})).digest('hex'));expect(matchesReplayPrefix([...before,...replay()],identity,witness)).toBe(true);
});

it('rejects modified stdout/details, native IDs, reordered tools and incomplete history',()=>{
 const original=replay();const witness=replayWitness(original,identity)!;
 for(const mutate of [
  (m:typeof original)=>{const p=m[3]!.parts[0]!;if(p.type==='toolCall')p.toolCallId='different';},
  (m:typeof original)=>{const p=m[3]!.parts[0]!;if(p.type==='toolCall')p.result!.details={changed:true};},
  (m:typeof original)=>{const p=m[3]!.parts[0]!;if(p.type==='toolCall')p.result!.parts[0]={id:'changed',type:'text',text:'different stdout'};},
  (m:typeof original)=>{m[1]!.parts.reverse();},
  (m:typeof original)=>{const p=m[3]!.parts[0]!;if(p.type==='toolCall')delete p.result;},
  (m:typeof original)=>{const p=m[3]!.parts[0]!;if(p.type==='toolCall')delete p.result!.details;},
 ]){const changed=structuredClone(original);mutate(changed);expect(matchesReplayPrefix(changed,identity,witness)).toBe(false);}
 expect(matchesReplayPrefix(original.slice(2),identity,witness)).toBe(false);
 expect(matchesReplayPrefix([...original,...original],identity,witness)).toBe(false);
});
it('rejects unsafe/excessive tool structures and duplicate native IDs',()=>{
 const tool=fixture.replay.find(u=>u.sessionUpdate==='tool_call')!;
 const cyclic:Record<string,unknown>={};cyclic.self=cyclic;
 expect(replayableUpdate({...tool,rawInput:cyclic,args:cyclic})).toBe(false);
 expect(replayableUpdate({...tool,rawOutput:'x'.repeat(1024*1024)})).toBe(false);
 expect(replayableUpdate({...tool,rawOutput:{bad:NaN}})).toBe(false);
 const p=new ReplayProjection();p.update(fixture.replay[0]!);p.update(tool);expect(()=>p.update(tool)).toThrow();
});

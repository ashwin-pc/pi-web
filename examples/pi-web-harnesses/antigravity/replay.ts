import {createHash} from 'node:crypto';
import type {TranscriptMessageDto} from '@ashwin-pc/pi-web/harnesses';
import {AcpError,object,type Row} from './protocol.js';
import {Projection} from './projection.js';

/** Deliberately narrow: tools, images, annotations and unknown content are not
 * verified. Chunk boundaries alone are irrelevant; role/part order is not. */
export function replayText(update:Row):boolean {
  if(!['user_message_chunk','agent_message_chunk','agent_thought_chunk'].includes(String(update.sessionUpdate)))return false;
  if(Object.keys(update).some(key=>!['sessionUpdate','content','messageId'].includes(key)))return false;
  if(update.messageId!==undefined&&(typeof update.messageId!=='string'||!update.messageId||update.messageId.length>512))return false;
  const content=object(update.content);
  return !!content&&Object.keys(content).every(key=>['type','text'].includes(key))&&content.type==='text'&&typeof content.text==='string';
}
export function replayWitness(messages:readonly TranscriptMessageDto[],identity:{harnessId:string;sessionId:string;cwd:string}):string|undefined {
  if(!messages.length||messages.length>512||messages.length%2)return;
  const canonical=[];
  for(const [i,message] of messages.entries()){
    const role=i%2===0?'user':'assistant';
    if(message.role!==role||message.status!=='completed'||message.isError||message.stopped||message.errorMessage)return;
    if(role==='assistant'&&message.stopReason!=='end_turn')return;
    const parts:Array<{type:'text'|'thinking';text:string}>=[];
    for(const part of message.parts){
      if((part.type!=='text'&&part.type!=='thinking')||typeof part.text!=='string'||role==='user'&&part.type!=='text')return;
      const last=parts.at(-1);if(last?.type===part.type)last.text+=part.text;else parts.push({type:part.type,text:part.text});
    }
    if(!parts.length||!parts.some(p=>p.text.length))return;
    canonical.push({role,parts});
  }
  const serialized=JSON.stringify({version:1,...identity,messages:canonical});
  if(Buffer.byteLength(serialized)>2*1024*1024)return;
  return 'v1:'+createHash('sha256').update(serialized).digest('hex');
}
/** Private staging only. Nothing is exposed until load ACK and exact digest
 * comparison. Transport bounds total bytes/frames; Projection bounds messages. */
export class ReplayProjection {
  readonly projection=new Projection();
  private user:string|undefined;
  private assistant=false;
  private turns=0;
  update(update:Row):void {
    if(!replayText(update))throw new AcpError('Unverified ACP replay content');
    const content=object(update.content)!;
    if(update.sessionUpdate==='user_message_chunk'){
      if(this.assistant){this.projection.finish('end_turn');this.assistant=false;}
      this.user=(this.user??'')+String(content.text);
      if(this.user.length>65536)throw new AcpError('ACP replay user limit exceeded');
      return;
    }
    if(!this.assistant){
      if(!this.user||++this.turns>256)throw new AcpError('Incomplete ACP replay order');
      this.projection.begin(`replay:${this.turns}`,this.user);this.user=undefined;this.assistant=true;
    }
    this.projection.update(update,`replay:${this.turns}`);
  }
  finish():Projection {
    if(this.user!==undefined||!this.assistant)throw new AcpError('Empty or incomplete ACP replay');
    this.projection.finish('end_turn');return this.projection;
  }
}

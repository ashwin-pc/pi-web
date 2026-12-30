import {randomUUID} from 'node:crypto';
import type {AdapterCreateInput, AdapterOpenInput, AdapterPromptInput, SessionAdapter, SessionHandle, ModelOperations} from '@ashwin-pc/pi-web/harnesses';
import {DEFAULT_APPROVAL_TIMEOUT_MS,jsonRoundTrip,type HarnessCapabilitiesDto,type SessionSnapshotDto,type SessionServiceEvent,type InteractionResponseDto,type InterruptReceiptDto,type PromptReceiptDto,type MessageDto} from '@ashwin-pc/pi-web/harnesses';
import {captureLaunch,type AntigravityOptions} from './launch.js';
import {AcpTransport} from './transport.js';
import {AcpError,initializeResult,object,text,stopReason,type Envelope} from './protocol.js';
import {Projection} from './projection.js';
import {ReplayProjection,replayableUpdate,replayWitness} from './replay.js';
import {interruptedEvidence,verifyInterrupted,verifyListing} from './interrupted.js';
import {modeConfig} from './mode.js';
import {permission,selection,type Permission} from './permissions.js';
import {elicitation,elicitationAnswer,type Elicitation} from './elicitation.js';
import {modelCatalog,type ModelCatalog} from './models.js';
import {thinkingConfig} from './thinking.js';
export type {AntigravityOptions} from './launch.js';
const deferred={status:'deferred' as const,reason:'Native discovery and unrestricted history replay are not supported'};
const coldOpen={status:'deferred' as const,reason:'Only verified text and supported tool history can reopen. Some interrupted sessions cannot be recovered.'};
function capabilities(id:string):HarnessCapabilitiesDto{return {harness:id,queue:false,steering:false,followUp:false,thinkingLevel:false,tree:false,compaction:false,retry:false,bash:false,extensions:false,interactions:true,approvalModes:true,executionPhases:true,cwdChange:false,historyRemoval:'binding',models:false,context:false,attachments:false,historyFork:false,lifecycle:{discovery:{...deferred},coldOpen:{...coldOpen},completeHistory:{...deferred}}};}
class AntigravityHandle implements SessionHandle {
  readonly harnessId:string; readonly sessionId:string;
  private snapshot:SessionSnapshotDto;
  private rpc?:AcpTransport;
  private catalog:ModelCatalog={models:[]};
  private modelMutation:'idle'|'pending'|'uncertain'='idle';
  readonly modelOperations: ModelOperations={
    supportsSelection:()=>this.snapshot.capabilities.models===true,
    mutationState:()=>this.modelMutation,
    list:async()=>{this.live();return {cwd:this.snapshot.cwd,current:this.snapshot.model,models:jsonRoundTrip(this.catalog.models),thinkingLevel:this.snapshot.thinkingLevel??'',thinkingLevels:this.snapshot.thinkingLevels??[]};},
    select:async choice=>{
      const rpc=this.live();
      if(choice.kind!=='native'||!this.snapshot.capabilities.models||!this.catalog.models.some(model=>model.id===choice.model))throw new AcpError('Model is not in the advertised Antigravity catalog');
      if(this.snapshot.phase!=='idle'||this.snapshot.activeExecution||this.modelMutation!=='idle'||this.controlPending)throw new AcpError('Antigravity model selection requires an idle session');
      const changeModel=choice.thinkingLevel===undefined||this.snapshot.model?.id!==choice.model;
      if(!changeModel&&choice.thinkingLevel!==undefined&&!this.snapshot.thinkingLevels?.includes(choice.thinkingLevel))throw new AcpError('Thinking level is not in the advertised Antigravity thinking choices');
      this.modelMutation='pending';this.stateEvent();
      try{
        if(changeModel){
        const request=rpc.request('session/set_config_option',{sessionId:this.snapshot.nativeSession.sessionId,configId:'model',value:choice.model});
        await request.sent;const result=object(await request.result);
        if(!result||!Array.isArray(result.configOptions))throw new AcpError('Invalid ACP model selection acknowledgment');
        this.applyConfig(result.configOptions);
        if(this.catalog.current?.id!==choice.model)throw new AcpError('Antigravity did not acknowledge the selected model');
        this.stateEvent();
        }
        if(choice.thinkingLevel!==undefined&&!this.snapshot.thinkingLevels?.includes(choice.thinkingLevel))throw new AcpError('Selected model does not advertise the requested thinking level',-32602);
        if(choice.thinkingLevel!==undefined&&choice.thinkingLevel!==this.snapshot.thinkingLevel){
          const thinking=rpc.request('session/set_config_option',{sessionId:this.snapshot.nativeSession.sessionId,configId:'thought_level',value:choice.thinkingLevel});
          await thinking.sent;const ack=object(await thinking.result);
          if(!ack||!Array.isArray(ack.configOptions))throw new AcpError('Invalid ACP thinking acknowledgment');
          this.applyConfig(ack.configOptions);
          if(this.catalog.current?.id!==choice.model)throw new AcpError('Antigravity thinking acknowledgment changed the selected model');
          if(this.snapshot.thinkingLevel!==choice.thinkingLevel)throw new AcpError('Antigravity did not acknowledge the selected thinking level');
        }
        this.modelMutation='idle';delete this.snapshot.error;this.stateEvent();return this.state();
      }catch(error){
        this.modelMutation=error instanceof AcpError&&typeof error.code==='number'?'idle':'uncertain';
        if(this.modelMutation==='uncertain'&&!rpc.closed)rpc.fail(new AcpError('Antigravity model update could not be reconciled'));
        this.stateEvent();throw error;
      }
    },
  };
  private applyConfig(value:unknown):void{
    const catalog=modelCatalog(value,this.harnessId),thinking=thinkingConfig(value);
    const mode=modeConfig(value);
    this.snapshot.approvalMode=mode;
    if(mode)this.snapshot.nativeSettings={...this.snapshot.nativeSettings,mode:mode.current};
    this.catalog=catalog;
    this.snapshot.capabilities.models=this.catalog.models.length>0;
    this.snapshot.capabilities.thinkingLevel=thinking.levels.length>0;
    this.snapshot.thinkingLevel=thinking.current;
    this.snapshot.thinkingLevels=thinking.levels;
    if(this.catalog.current){
      this.catalog.current={...this.catalog.current,thinkingLevels:thinking.levels,reasoning:thinking.levels.length>0};
      this.catalog.models=this.catalog.models.map(model=>model.id===this.catalog.current!.id?this.catalog.current!:model);
      this.snapshot.model=this.catalog.current;
    }
  }
  async setApprovalMode(mode:string):Promise<void>{
    const rpc=this.live(), prior=this.snapshot.approvalMode;
    if(this.snapshot.phase!=='idle'||this.snapshot.activeExecution||this.modelMutation!=='idle'||this.controlPending||this.controls.size||!prior?.choices.some(c=>c.id===mode))throw new AcpError('An idle session and an advertised mode are required');
    if(mode===prior.current)return;
    const model=this.snapshot.model?.id, thinking=this.snapshot.thinkingLevel;
    this.controlPending=true;
    try {
      const request=rpc.request('session/set_config_option',{sessionId:this.snapshot.nativeSession.sessionId,configId:'mode',value:mode});
      await request.sent;
      const result=object(await request.result);
      if(modeConfig(result?.configOptions)?.current!==mode)throw new AcpError('Antigravity did not acknowledge the mode');
      this.applyConfig(result!.configOptions);
      if(this.snapshot.model?.id!==model||this.snapshot.thinkingLevel!==thinking)throw new AcpError('Antigravity mode update changed other settings');
      this.stateEvent();
    }catch(error){
      if(!(error instanceof AcpError&&typeof error.code==='number'&&this.snapshot.approvalMode?.current===prior.current)&&!rpc.closed)rpc.fail(new AcpError('Antigravity mode update could not be verified'));
      throw error;
    }finally{this.controlPending=false;}
  }
  private listeners=new Set<(e:SessionServiceEvent)=>void>();
  private projection=new Projection(); private controls=new Map<string,Permission>();
  private questions=new Map<string,Elicitation>();
  private cancelledQuestionExecution?:string;
  private retiring=false;private controlPending=false;private disposed?:Promise<void>;
  private hasPrompted=false;
  private loadSupported=false;
  private replayEligible=true;
  private restoring?:ReplayProjection;
  private loaded=false;
  private interrupted=false;
  private invalidateWitness(permanent=false):void {delete this.snapshot.nativeSession.replayWitness;if(this.snapshot.nativeSession.status==='resumable')this.snapshot.nativeSession.status='live-only';if(permanent)this.replayEligible=false;}
  private refreshWitness():void {
    this.invalidateWitness();
    const sessionId=this.snapshot.nativeSession.sessionId;
    if(!this.loadSupported||!this.replayEligible||!sessionId)return;
    const witness=replayWitness(this.projection.messages,{harnessId:this.harnessId,sessionId,cwd:this.snapshot.cwd});
    if(witness){this.snapshot.nativeSession.replayWitness=this.interrupted?`interrupted:${witness}`:witness;this.snapshot.nativeSession.status='resumable';}
  }
  constructor(input:AdapterCreateInput,private options:AntigravityOptions,private launch:ReturnType<typeof captureLaunch>,private releaseOwnership:()=>void=()=>{},private ownsNative:()=>boolean=()=>false){
    this.harnessId=options.id??'antigravity';this.sessionId=input.sessionId??randomUUID();
    this.snapshot={cwd:input.cwd,sessionId:this.sessionId,sessionTitle:'Antigravity session',harnessId:this.harnessId,nativeSession:{harnessId:this.harnessId,persistence:'persistent',status:'live-only'},phase:'starting',activity:'idle',pendingInteractions:[],capabilities:capabilities(this.harnessId),isStreaming:false,outputStreaming:false,isRetrying:false,isCompacting:false,stats:{userMessages:0,assistantMessages:0,toolResults:0,totalMessages:0}};
  }
  async start(input:AdapterCreateInput,restore?:AdapterOpenInput['nativeSession'],lostPrompt?:string):Promise<this>{
    if(input.signal?.aborted)throw new AcpError('Antigravity creation aborted');
    const rpc=new AcpTransport(this.launch.prepare(input.cwd),{message:f=>this.ingress(f),closed:e=>this.unavailable(e.message)},this.options.requestTimeoutMs);this.rpc=rpc;
    const abort=()=>{void this.dispose();};input.signal?.addEventListener('abort',abort,{once:true});
    try {
      const init=rpc.request('initialize',{protocolVersion:1,clientInfo:{name:'pi-web',version:'0.7.0'},clientCapabilities:{fs:{readTextFile:false,writeTextFile:false},terminal:false,auth:{terminal:false},elicitation:{form:{}}}},this.options.startupTimeoutMs??15000);await init.sent;const initialized=await init.result;initializeResult(initialized);
      this.loadSupported=object(object(initialized)?.agentCapabilities)?.loadSession===true;
      let trace:string|undefined;
      if(restore){
        this.loaded=true; // Failed restoration must never close/mutate the retained session.
        if(!this.loadSupported)throw new AcpError('Antigravity load replay is not advertised');
        this.interrupted=!!lostPrompt||!!restore.replayWitness?.startsWith('interrupted:');
        if(this.interrupted){
          if(!object(object(object(object(initialized)?.agentCapabilities)?.sessionCapabilities)?.list))throw new AcpError('No native listing support');
          await verifyListing(rpc,restore.sessionId!,input.cwd);
          if(lostPrompt)trace=await interruptedEvidence(this.launch.appRoot,restore.sessionId!);
        }
        this.snapshot.nativeSession.sessionId=restore.sessionId;
        this.restoring=new ReplayProjection();
      }
      const next=rpc.request(restore?'session/load':'session/new',{...(restore?{sessionId:restore.sessionId}:{}),cwd:input.cwd,mcpServers:[]},this.options.startupTimeoutMs??15000);await next.sent;const result=object(await next.result);
      const nativeId=text(result?.sessionId,'session id',4096);
      if(restore){
        if(nativeId!==restore.sessionId)throw new AcpError('Foreign ACP replay identity');
        const projection=this.restoring!.finish();
        if(lostPrompt){
          if(!trace||trace!==await interruptedEvidence(this.launch.appRoot,nativeId))throw new AcpError('Antigravity history changed during recovery');
          verifyInterrupted(trace,lostPrompt,projection.messages);
        }
        if(this.interrupted)projection.messages[1]!.interrupted=true;
        this.projection=projection;this.restoring=undefined;this.hasPrompted=true;this.refreshWitness();
        if(!this.snapshot.nativeSession.replayWitness||(!lostPrompt&&this.snapshot.nativeSession.replayWitness!==restore.replayWitness))throw new AcpError('Antigravity replay witness mismatch');
      }else this.snapshot.nativeSession.sessionId=nativeId;
      this.applyConfig(result?.configOptions);
      if(result?.modes!==undefined){const modes=object(result.modes);if(!modes||!Array.isArray(modes.availableModes))throw new AcpError('Invalid ACP modes');const current=text(modes.currentModeId,'current mode',512);if(!modes.availableModes.some(v=>object(v)?.id===current)||this.snapshot.approvalMode&&(this.snapshot.approvalMode.current!==current||this.snapshot.approvalMode.choices.some(c=>!(modes.availableModes as unknown[]).some(v=>object(v)?.id===c.id))))throw new AcpError('Invalid ACP current mode');this.snapshot.nativeSettings={mode:current};}
      if(this.retiring||rpc.closed||input.signal?.aborted)throw new AcpError('Antigravity creation retired');
      this.snapshot.phase='idle';this.stateEvent();return this;
    } catch(e){await this.dispose();throw e;}finally{input.signal?.removeEventListener('abort',abort);}
  }
  state():SessionSnapshotDto{return jsonRoundTrip({...this.snapshot,modelMutation:this.modelMutation==='idle'?null:{status:this.modelMutation,reason:this.modelMutation==='pending'?'Native model update pending':'Native model update uncertain; session unavailable'}});}
  async messages():Promise<MessageDto[]>{return jsonRoundTrip(this.projection.messages);}
  subscribe(listener:(e:SessionServiceEvent)=>void):()=>void{this.listeners.add(listener);return()=>this.listeners.delete(listener);}
  private emit(event:SessionServiceEvent):void{
    let failed=false;
    for(const listener of [...this.listeners])try{listener(jsonRoundTrip(event));}catch{failed=true;}
    if(failed&&!this.rpc?.closed)queueMicrotask(()=>this.rpc?.fail(new AcpError('Antigravity event consumer failed')));
  }
  private stateEvent():void{
    if(this.snapshot.activeExecution)this.snapshot.activity=this.controls.size?'waiting-approval':this.questions.size?'waiting-input':'working';
    this.snapshot.stats={userMessages:this.projection.messages.filter(m=>m.role==='user').length,assistantMessages:this.projection.messages.filter(m=>m.role==='assistant').length,toolResults:0,totalMessages:this.projection.messages.length};this.snapshot.pendingInteractions=[...this.controls.values(),...this.questions.values()].map(c=>c.request);this.emit({type:'state',state:this.state()});}
  private live():AcpTransport{if(!this.rpc||!this.rpc.accepting||this.retiring||this.snapshot.phase==='unavailable')throw new AcpError('Antigravity session unavailable');return this.rpc;}
  async prompt(input:AdapterPromptInput):Promise<PromptReceiptDto>{
    const rpc=this.live();
    if(this.modelMutation!=='idle'||this.snapshot.activeExecution||this.controlPending||this.controls.size)throw new AcpError('Antigravity already has active work');
    if(input.mode!=='prompt'||input.attachments.length||input.contextGuard!==undefined||input.expectedExecutionId!==undefined||!input.executionId||typeof input.message!=='string'||!input.message||input.message.length>65536)throw new AcpError('Antigravity supports plain text prompt only');
    this.projection.validateAdmission();this.invalidateWitness();this.cancelledQuestionExecution=undefined;rpc.resetBudget();this.snapshot.activeExecution={id:input.executionId,owner:'host'};this.snapshot.phase='running';this.snapshot.activity='working';this.snapshot.isStreaming=true;this.snapshot.outputStreaming=true;
    const user=this.projection.begin(input.executionId,input.message,input.clientMessageId);this.emit({type:'message_replace',sessionId:this.sessionId,message:user,final:true});this.stateEvent();
    const pending=rpc.request('session/prompt',{sessionId:this.snapshot.nativeSession.sessionId,prompt:[{type:'text',text:input.message}]},this.options.promptTimeoutMs??null);
    void pending.result.then(v=>this.terminal(input.executionId,stopReason(v))).catch(()=>rpc.fail(new AcpError('Antigravity prompt failed')));
    this.hasPrompted=true;
    await pending.sent;return {sessionId:this.sessionId,executionId:input.executionId,acknowledgement:'not-exposed'};
  }
  async interrupt(expectedExecutionId:string):Promise<InterruptReceiptDto>{
    const rpc=this.live();if(this.snapshot.activeExecution?.id!==expectedExecutionId||this.controlPending)throw new AcpError('Stale Antigravity execution guard');
    this.invalidateWitness(true);this.cancelledQuestionExecution=expectedExecutionId;this.controlPending=true;
    try{this.cancelInteractions('disconnect');await rpc.notify('session/cancel',{sessionId:this.snapshot.nativeSession.sessionId});return {sessionId:this.sessionId,executionId:expectedExecutionId,acknowledged:false};}
    finally{this.controlPending=false;}
  }
  private ingress(frame:Envelope):void{
    if(this.retiring){if(frame.id!==undefined){if(frame.method==='session/request_permission')void this.rpc?.respond(frame.id,{outcome:{outcome:'cancelled'}}).catch(()=>{});else if(frame.method==='elicitation/create')void this.rpc?.respond(frame.id,{action:'cancel'}).catch(()=>{});}return;}
    if(this.restoring&&frame.id!==undefined)throw new AcpError('Unexpected ACP request during replay');
    if(frame.method==='session/request_permission'&&frame.id!==undefined){
      this.invalidateWitness();
      const execution=this.snapshot.activeExecution?.id;if(!execution)throw new AcpError('ACP permission outside active prompt');
      if(execution===this.cancelledQuestionExecution){void this.rpc!.respond(frame.id,{outcome:{outcome:'cancelled'}}).catch(()=>{});return;}
      const c=permission(frame.params,frame.id,this.sessionId,this.snapshot.nativeSession.sessionId!,execution,this.options.interactionTimeoutMs??DEFAULT_APPROVAL_TIMEOUT_MS);
      if(this.controls.size>=16)throw new AcpError('Too many ACP permissions');
      c.timer=setTimeout(()=>this.resolveControl(c,undefined,'expired'),c.request.timeout);this.controls.set(c.request.id,c);this.emit({type:'interaction',request:c.request});this.stateEvent();return;
    }
    if(frame.method==='elicitation/create'&&frame.id!==undefined){
      const execution=this.snapshot.activeExecution?.id;
      if(execution&&execution===this.cancelledQuestionExecution){void this.rpc!.respond(frame.id,{action:'cancel'}).catch(()=>{});return;}
      if(!execution||this.controlPending||this.questions.size>=16){void this.rpc!.respond(frame.id,undefined,{code:-32602,message:'No active elicitation context'}).catch(()=>{});return;}
      try {
        const c=elicitation(frame.params,frame.id,this.sessionId,this.snapshot.nativeSession.sessionId!,execution,this.options.questionTimeoutMs??600000);
        // A form and its reply need not have a matching tool row in session/load.
        // A later text-only projection cannot corroborate that missing context.
        this.invalidateWitness(true);
        this.questions.set(c.request.id,c);
        c.timer=setTimeout(()=>this.resolveQuestion(c,{action:'cancel'},'expired'),c.request.timeout);
        this.emit({type:'interaction',request:c.request});this.stateEvent();
      }catch{void this.rpc!.respond(frame.id,undefined,{code:-32602,message:'Unsupported elicitation form'}).catch(()=>{});}
      return;
    }
    if(frame.id!==undefined){void this.rpc!.respond(frame.id,undefined,{code:-32601,message:'Method not supported'}).catch(()=>{});return;}
    if(frame.method!=='session/update')throw new AcpError('Unsupported ACP notification');
    const p=object(frame.params);if(!p||p.sessionId!==this.snapshot.nativeSession.sessionId)throw new AcpError('Foreign ACP session update');const update=object(p.update);if(!update)throw new AcpError('Invalid ACP update');
    if(update.sessionUpdate==='config_option_update'){this.applyConfig(update.configOptions);this.stateEvent();return;}
    if(update.sessionUpdate==='current_mode_update'){
      const mode=text(update.currentModeId,'mode',128);
      this.snapshot.nativeSettings={...this.snapshot.nativeSettings,mode};
      if(this.snapshot.approvalMode)this.snapshot.approvalMode={...this.snapshot.approvalMode,current:mode};
      this.stateEvent();return;
    }
    const metadata=['available_commands_update','usage_update','session_info_update'].includes(String(update.sessionUpdate));
    if(metadata)return; // bounded by transport; no billing/terminal/settings claims
    if(this.restoring){this.restoring.update(update);return;}
    if(!replayableUpdate(update)||update.status==='failed')this.invalidateWitness(true);
    const execution=this.snapshot.activeExecution?.id;if(!execution)throw new AcpError('ACP content outside active prompt');
    const message=this.projection.update(update,execution);this.flushQuestionRevisions();if(message)this.emit({type:'message_replace',sessionId:this.sessionId,message,final:message.executionId!==execution});
  }
  private flushQuestionRevisions():void{
    if(this.projection.questionDrifted)this.invalidateWitness(true);
    for(const message of this.projection.takeRevisions())this.emit({type:'message_replace',sessionId:this.sessionId,message,final:true});
  }
  private terminal(executionId:string,reason:string):void{
    if(this.snapshot.activeExecution?.id!==executionId||this.retiring)throw new AcpError('Stale ACP terminal');
    // An inline question is a complete assistant message but unfinished work.
    // Never let a pre-existing queued follow-up become its answer.
    const incomplete=this.questions.size>0||this.projection.hasUnfinishedTools();const message=this.projection.finish(reason);this.flushQuestionRevisions();if(message)this.emit({type:'message_replace',sessionId:this.sessionId,message,final:true});
    this.cancelInteractions('disconnect');this.snapshot.activeExecution=undefined;this.snapshot.phase='idle';this.snapshot.activity='idle';this.snapshot.isStreaming=false;this.snapshot.outputStreaming=false;
    if(reason==='end_turn'&&!incomplete)this.refreshWitness();else this.invalidateWitness(true);
    this.emit({type:'execution_terminal',terminal:{sessionId:this.sessionId,executionId,outcome:reason==='cancelled'?'interrupted':reason==='end_turn'&&!incomplete?'succeeded':reason==='refusal'?'failed':'incomplete',observedAt:new Date().toISOString()}});this.stateEvent();
  }
  respondInteraction(response:InteractionResponseDto):boolean{const question=this.questions.get(response.id);
    if(question){
      if(this.retiring||!this.rpc?.accepting)return false;
      const result=elicitationAnswer(question,response,this.snapshot.activeExecution?.id);
      // Leave room for the envelope. An oversized user reply must not destroy
      // the transport (and the rest of a still-running native conversation).
      if(result===false||Buffer.byteLength(JSON.stringify(result))>240*1024)return false;
      this.resolveQuestion(question,result,'responded');return true;
    }
    const c=this.controls.get(response.id);
    if(!c||this.retiring||!this.rpc?.accepting)return false;
    // After sleep the deadline can pass before the timer callback runs.
    if(!(Date.parse(c.request.expiresAt!)>Date.now())){this.resolveControl(c,undefined,'expired');return false;}
    const chosen=selection(c,response,this.sessionId,this.snapshot.activeExecution?.id);
    if(chosen===false)return false;
    this.resolveControl(c,chosen,'responded');return true;
  }
  private resolveControl(c:Permission,chosen:string|undefined,reason:'responded'|'expired'|'cancelled'|'disposed'):void{if(!this.controls.delete(c.request.id))return;if(!chosen||!c.request.choices?.some(choice=>c.choices.get(choice.id)===chosen&&choice.meaning==='accept'&&choice.persistence==='request'))this.invalidateWitness(true);clearTimeout(c.timer);if(this.rpc&&!this.rpc.closed)void this.rpc.respond(c.rpcId,{outcome:chosen===undefined?{outcome:'cancelled'}:{outcome:'selected',optionId:chosen}}).catch(()=>{});this.emit({type:'interaction_resolved',sessionId:this.sessionId,id:c.request.id,reason});this.stateEvent();}
  private resolveQuestion(c:Elicitation,result:{action:'cancel'}|{action:'accept';content:Record<string,string|string[]|boolean>},reason:'responded'|'expired'|'cancelled'|'disposed'):void {
    if(!this.questions.delete(c.request.id))return;clearTimeout(c.timer);
    if(this.rpc&&!this.rpc.closed)void this.rpc.respond(c.rpcId,result).catch(()=>{});
    this.emit({type:'interaction_resolved',sessionId:this.sessionId,id:c.request.id,reason});this.stateEvent();
  }
  cancelInteractions(reason:'timeout'|'disconnect'|'disposed'):void{for(const q of [...this.questions.values()])this.resolveQuestion(q,{action:'cancel'},reason==='timeout'?'expired':reason==='disposed'?'disposed':'cancelled');for(const c of [...this.controls.values()])this.resolveControl(c,undefined,reason==='timeout'?'expired':reason==='disposed'?'disposed':'cancelled');}
  private unavailable(error:string):void{
    this.invalidateWitness(true);
    const execution=this.snapshot.activeExecution?.id;this.cancelInteractions('disconnect');const message=this.projection.finish('transport_failure');this.flushQuestionRevisions();if(message)this.emit({type:'message_replace',sessionId:this.sessionId,message,final:true});
    this.snapshot.activeExecution=undefined;this.snapshot.phase='unavailable';this.snapshot.activity='idle';this.snapshot.nativeSession.status='unavailable';this.snapshot.isStreaming=false;this.snapshot.outputStreaming=false;this.snapshot.error=error;
    if(execution)this.emit({type:'execution_terminal',terminal:{sessionId:this.sessionId,executionId:execution,outcome:'lost',observedAt:new Date().toISOString()}});this.stateEvent();
  }
  retirementConfirmed():boolean{return !this.rpc||this.rpc.reaped===true;}
  nativeOwnershipUnconfirmed():void{this.snapshot.error='Native ownership unconfirmed';}
  dispose():Promise<void>{if(this.disposed)return this.disposed;this.retiring=true;this.cancelInteractions('disposed');if(this.snapshot.activeExecution&&this.rpc&&!this.rpc.closed)void this.rpc.notify('session/cancel',{sessionId:this.snapshot.nativeSession.sessionId}).catch(()=>{});this.disposed=(async()=>{const rpc=this.rpc;if(!this.loaded&&!this.hasPrompted&&this.ownsNative()&&rpc&&!rpc.closed&&this.snapshot.nativeSession.sessionId){let timer:ReturnType<typeof setTimeout>|undefined;try{await Promise.race([(async()=>{const close=rpc.request('session/close',{sessionId:this.snapshot.nativeSession.sessionId});await close.sent;await close.result;})().catch(()=>{}),new Promise<void>(resolve=>{timer=setTimeout(resolve,250);})]);}finally{clearTimeout(timer);}}await rpc?.dispose();if(!rpc||rpc.reaped)this.releaseOwnership();})();return this.disposed;}
}
export function createAntigravityAdapter(options:AntigravityOptions={}):SessionAdapter{
  const captured={...options,args:options.args?[...options.args]:undefined};const launch=captureLaunch(captured);const id=options.id??'antigravity';const owners=new Set<string>();let setupRetirementUnconfirmed=false;
  const create:SessionAdapter['create']=async input=>{
    input.signal?.throwIfAborted();
    if(setupRetirementUnconfirmed)throw new AcpError('Prior Antigravity setup retirement is unconfirmed; inspect the owned process before retrying');
    if(input.persistence==='ephemeral')throw new AcpError('Antigravity ephemeral persistence is not validated');
    let native:string|undefined;let claimed=false;
    const handle=new AntigravityHandle(input,captured,launch,()=>{if(claimed)owners.delete(native!);},()=>claimed);
    try{
      await handle.start(input);native=handle.state().nativeSession.sessionId!;
      if(owners.has(native)){await handle.dispose();throw new AcpError('Duplicate live Antigravity native session ownership');}
      owners.add(native);claimed=true;input.signal?.throwIfAborted();input.onRegistered?.(handle);return handle;
    }catch(error){
      if(!handle.retirementConfirmed()){try{await handle.dispose();}catch{}}
      if(!handle.retirementConfirmed()){setupRetirementUnconfirmed=true;handle.nativeOwnershipUnconfirmed();}
      throw error;
    }
  };
  async function restore(input:AdapterOpenInput,lostPrompt?:string){
      const ref=input.nativeSession;
      const eligible=lostPrompt ? ref.status==='unavailable'&&ref.replayWitness===undefined : ref.status==='resumable'&&typeof ref.replayWitness==='string'&&/^(?:v[12]|interrupted:v2):[0-9a-f]{64}$/.test(ref.replayWitness);
      if(ref.harnessId!==id||ref.persistence!=='persistent'||!eligible||typeof ref.sessionId!=='string'||!ref.sessionId||ref.sessionId.length>4096)throw new AcpError('Antigravity cold open and complete history are deferred without verified replay witness');
      if(setupRetirementUnconfirmed)throw new AcpError('Prior Antigravity setup retirement is unconfirmed');
      if(owners.has(ref.sessionId))throw new AcpError('Duplicate live Antigravity native session ownership');
      const native=ref.sessionId;owners.add(native);
      const handle=new AntigravityHandle({cwd:input.cwd,sessionId:input.sessionId},captured,launch,()=>owners.delete(native),()=>true);
      try{return await handle.start({cwd:input.cwd,sessionId:input.sessionId},ref,lostPrompt);}
      catch(error){
        try{await handle.dispose();}catch{}
        if(!handle.retirementConfirmed()){setupRetirementUnconfirmed=true;handle.nativeOwnershipUnconfirmed();}
        throw error;
      }
  }
  return {webIdentity:'host',harness:{id,name:'Antigravity',enabled:true,available:launch.available,...(!launch.available?{unavailableReason:'Antigravity executable not found'}:{}),capabilities:capabilities(id)}, create, prepareDraft:create,
    open:input=>restore(input),recoverInterrupted:(input,firstMessage)=>restore(input,firstMessage),
    async list(){throw new AcpError('Antigravity native discovery is deferred');}};
}

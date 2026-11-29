export type BackgroundJobName='maintenance'|'notification_delivery'|'observability';
export type BackgroundJobStatus='never'|'running'|'succeeded'|'failed';
export type BackgroundJob={name:BackgroundJobName;status:BackgroundJobStatus;lastStartedAt:string|null;lastSuccessAt:string|null;lastFailureAt:string|null;lastFailureCode:string|null;heartbeatAt:string|null;leaseUntil:string|null;consecutiveFailures:number;skippedCount:number;lastSkippedAt:string|null;inflight:boolean};
export type BackgroundJobRun={id:string;status:'running'|'succeeded'|'failed'|'lease_expired';startedAt:string;finishedAt:string|null;errorCode:string|null};

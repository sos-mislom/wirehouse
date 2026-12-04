import { DismissibleMessage } from "../../ui";
import type {FormEvent} from "react";
import type {EntityDocument} from "../../../../../packages/contracts/src/business-workflows";
import {Button,IconButton,Input} from "../../ui";
import {ActionIcon} from "./ActionIcon";
import {useResource,Feedback,date,fetchDocumentBlob,openDocument,uploadDocumentVersion} from "./shared";
import { deliverFile } from "../../platform/native";
import {FileTransferProgress,useFileTransfer} from "../../ui/FileTransferProgress";
import {sessionIdentity} from "../../platform/session-identity";
import {QUEUED_MESSAGE} from '../../platform/outbox';
export function DocumentVersions({token,document,canWrite,onUpdated}:{token:string;document:EntityDocument;canWrite:boolean;onUpdated:(document:EntityDocument)=>Promise<void>}) {
  const history=useResource<{items:EntityDocument[]}>(token,`/api/documents/${document.id}/versions`,{items:[]});
  const latest=history.data.items[0];
  const transfer=useFileTransfer(`${sessionIdentity(token)}/${document.id}`);
  const submit=(e:FormEvent<HTMLFormElement>)=>{
    e.preventDefault();const form=e.currentTarget,body=new FormData(form),file=body.get("versionFile");
    if(!(file instanceof File)||!file.size)return;
    void history.run(async()=>{const result=await transfer.track(progress=>uploadDocumentVersion(token,file,document,String(body.get("reason")),progress));form.reset();await onUpdated(result.item);},"Версия сохранена");
  };
  return <section className="document-version-history" aria-label="Версии документа">
    <h3>Версии</h3><Feedback {...history}/>
    {history.notice===QUEUED_MESSAGE&&<DismissibleMessage message="Сохранено на телефоне. Отправится при подключении." className="notice" role="status" />}
    <ol className="document-version-list">{history.data.items.map((item)=><li key={item.id}>
      <div>
        {item.id === document.id ? <strong>Версия {item.sourceVersion ?? item.version ?? 1}</strong> :
          <Button variant="text" onClick={() => void history.run(() => openDocument(token,item.id), "")}>
            Версия {item.sourceVersion ?? item.version ?? 1}
          </Button>}
        <small>{date(item.createdAt)} · {item.source==="one_c"?"1С":item.authorName??"bytrix"}</small>{item.versionReason&&<p>{item.versionReason}</p>}
      </div>
      <IconButton label={`Скачать версию ${item.version??1}`} busy={history.busy} onClick={()=>void history.run(async()=>deliverFile(await fetchDocumentBlob(token,item.id),item.name),"")}><ActionIcon name="download"/></IconButton>
    </li>)}</ol>
    {canWrite&&document.source!=="one_c"&&!document.url&&latest?.id===document.id&&<form className="document-version-form" onSubmit={submit}>
      <label>Новая версия<Input type="file" name="versionFile" required accept=".pdf,.docx,.xlsx,.txt,.dxf,image/jpeg,image/png,image/webp"/></label>
      <label>Что изменилось<Input name="reason" required maxLength={10000}/></label>
      <FileTransferProgress state={transfer.state}/>
      <Button type="submit" variant="primary" busy={history.busy}>{transfer.state?.stage==="failed"?"Повторить отправку":"Сохранить версию"}</Button>
    </form>}
  </section>;
}

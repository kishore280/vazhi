import uuid

from fastapi import APIRouter, Depends, HTTPException, Request, UploadFile
from pydantic import BaseModel

from vazhi.config import settings
from vazhi.knowledge.parsers.pdf import extract_text_from_pdf
from vazhi.services import eval_run_service, knowledge_service

from server.auth import require_uid
from server.rate_limit import enforce_rate_limit, get_client_ip

router = APIRouter(prefix="/api/knowledge", tags=["knowledge"])


class CreateKnowledgeBaseRequest(BaseModel):
    name: str


class UpdateKnowledgeBaseRequest(BaseModel):
    name: str


class RunEvaluationRequest(BaseModel):
    num_questions: int = 5
    use_ragas: bool = True


class IngestDocumentRequest(BaseModel):
    content: str
    filename: str = "document.md"
    preset_id: str = "general"
    parser_config: dict | None = None


class UpdateDocumentRequest(BaseModel):
    filename: str | None = None
    content: str | None = None
    preset_id: str | None = None
    parser_config: dict | None = None
    reindex: bool = False


class ReindexDocumentRequest(BaseModel):
    preset_id: str = "general"
    content: str | None = None
    parser_config: dict | None = None


class QueryKnowledgeBaseRequest(BaseModel):
    query_text: str
    top_k: int = 3
    mode: str = "hybrid"
    rerank: bool = True


@router.get("/databases")
async def list_knowledge_bases(uid: str = Depends(require_uid)):
    kbs = await knowledge_service.list_knowledge_bases(uid=uid)
    return {"databases": [kb.to_dict() for kb in kbs]}


@router.post("/databases")
async def create_knowledge_base(body: CreateKnowledgeBaseRequest, uid: str = Depends(require_uid)):
    kb = await knowledge_service.create_knowledge_base(uid=uid, name=body.name)
    return kb.to_dict()


@router.put("/databases/{kb_id}")
async def update_knowledge_base(kb_id: str, body: UpdateKnowledgeBaseRequest, uid: str = Depends(require_uid)):
    try:
        kb = await knowledge_service.update_knowledge_base(uid=uid, kb_id=kb_id, name=body.name)
    except PermissionError as e:
        raise HTTPException(status_code=404, detail=str(e)) from e
    except ValueError as e:
        raise HTTPException(status_code=422, detail=str(e)) from e
    return kb.to_dict()


@router.delete("/databases/{kb_id}")
async def delete_knowledge_base(kb_id: str, uid: str = Depends(require_uid)):
    try:
        await knowledge_service.delete_knowledge_base(uid=uid, kb_id=kb_id)
    except PermissionError as e:
        raise HTTPException(status_code=404, detail=str(e)) from e
    return {"status": "deleted", "kb_id": kb_id}


@router.post("/databases/{kb_id}/documents")
async def ingest_document(kb_id: str, body: IngestDocumentRequest, uid: str = Depends(require_uid)):
    doc_id = uuid.uuid4().hex
    try:
        records = await knowledge_service.ingest_document(
            uid=uid,
            kb_id=kb_id,
            doc_id=doc_id,
            content=body.content,
            filename=body.filename,
            preset_id=body.preset_id,
            parser_config=body.parser_config,
        )
    except PermissionError as e:
        raise HTTPException(status_code=404, detail=str(e)) from e
    return {"status": "ingested", "doc_id": doc_id, "chunk_count": len(records)}


@router.post("/databases/{kb_id}/documents/upload")
async def upload_document(kb_id: str, file: UploadFile, uid: str = Depends(require_uid)):
    filename = file.filename or "document"
    raw = await file.read()

    if filename.lower().endswith(".pdf"):
        content = extract_text_from_pdf(raw)
    else:
        content = raw.decode("utf-8", errors="replace")

    if not content.strip():
        raise HTTPException(status_code=422, detail="No extractable text found in file")

    doc_id = uuid.uuid4().hex
    try:
        records = await knowledge_service.ingest_document(
            uid=uid, kb_id=kb_id, doc_id=doc_id, content=content, filename=filename
        )
    except PermissionError as e:
        raise HTTPException(status_code=404, detail=str(e)) from e
    return {"status": "ingested", "doc_id": doc_id, "chunk_count": len(records)}


@router.get("/databases/{kb_id}/documents")
async def list_documents(kb_id: str, uid: str = Depends(require_uid)):
    try:
        documents = await knowledge_service.list_documents(uid=uid, kb_id=kb_id)
    except PermissionError as e:
        raise HTTPException(status_code=404, detail=str(e)) from e
    return {"documents": documents}


@router.get("/databases/{kb_id}/documents/{doc_id}/chunks")
async def list_document_chunks(kb_id: str, doc_id: str, uid: str = Depends(require_uid)):
    try:
        return await knowledge_service.list_document_chunks(uid=uid, kb_id=kb_id, doc_id=doc_id)
    except (PermissionError, FileNotFoundError) as e:
        raise HTTPException(status_code=404, detail=str(e)) from e


@router.put("/databases/{kb_id}/documents/{doc_id}")
async def update_document(kb_id: str, doc_id: str, body: UpdateDocumentRequest, uid: str = Depends(require_uid)):
    try:
        return await knowledge_service.update_document(
            uid=uid,
            kb_id=kb_id,
            doc_id=doc_id,
            filename=body.filename,
            content=body.content,
            preset_id=body.preset_id,
            parser_config=body.parser_config,
            reindex=body.reindex,
        )
    except (PermissionError, FileNotFoundError) as e:
        raise HTTPException(status_code=404, detail=str(e)) from e
    except ValueError as e:
        raise HTTPException(status_code=422, detail=str(e)) from e


@router.post("/databases/{kb_id}/documents/{doc_id}/reindex")
async def reindex_document(kb_id: str, doc_id: str, body: ReindexDocumentRequest, uid: str = Depends(require_uid)):
    try:
        return await knowledge_service.update_document(
            uid=uid,
            kb_id=kb_id,
            doc_id=doc_id,
            content=body.content,
            preset_id=body.preset_id,
            parser_config=body.parser_config,
            reindex=True,
        )
    except (PermissionError, FileNotFoundError) as e:
        raise HTTPException(status_code=404, detail=str(e)) from e
    except ValueError as e:
        raise HTTPException(status_code=422, detail=str(e)) from e


@router.delete("/databases/{kb_id}/documents/{doc_id}")
async def delete_document(kb_id: str, doc_id: str, uid: str = Depends(require_uid)):
    try:
        await knowledge_service.delete_document(uid=uid, kb_id=kb_id, doc_id=doc_id)
    except (PermissionError, FileNotFoundError) as e:
        raise HTTPException(status_code=404, detail=str(e)) from e
    return {"status": "deleted", "doc_id": doc_id}


@router.get("/databases/{kb_id}/chunks/{chunk_id}")
async def get_chunk(kb_id: str, chunk_id: str, uid: str = Depends(require_uid)):
    try:
        chunk = await knowledge_service.get_chunk(uid=uid, kb_id=kb_id, chunk_id=chunk_id)
    except PermissionError as e:
        raise HTTPException(status_code=404, detail=str(e)) from e
    if chunk is None:
        raise HTTPException(status_code=404, detail="Chunk not found")
    return chunk


@router.post("/databases/{kb_id}/query")
async def query_knowledge_base(kb_id: str, body: QueryKnowledgeBaseRequest, uid: str = Depends(require_uid)):
    try:
        results = await knowledge_service.query_knowledge_base(
            uid=uid,
            kb_id=kb_id,
            query_text=body.query_text,
            top_k=body.top_k,
            mode=body.mode,
            rerank=body.rerank,
        )
    except PermissionError as e:
        raise HTTPException(status_code=404, detail=str(e)) from e
    return {"results": results}


@router.post("/databases/{kb_id}/eval")
async def run_evaluation(
    kb_id: str,
    body: RunEvaluationRequest,
    request: Request,
    uid: str = Depends(require_uid),
):
    enforce_rate_limit(
        "eval",
        f"{uid}:{get_client_ip(request)}",
        limit=settings.rate_limit_eval_per_min,
        window_seconds=60,
    )
    try:
        return await eval_run_service.run_evaluation(
            uid=uid,
            kb_id=kb_id,
            num_questions=body.num_questions,
            use_ragas=body.use_ragas,
        )
    except PermissionError as e:
        raise HTTPException(status_code=404, detail=str(e)) from e


@router.get("/databases/{kb_id}/eval")
async def list_evaluation_runs(kb_id: str, uid: str = Depends(require_uid)):
    try:
        runs = await eval_run_service.list_evaluation_runs(uid=uid, kb_id=kb_id)
    except PermissionError as e:
        raise HTTPException(status_code=404, detail=str(e)) from e
    return {"runs": runs}


@router.get("/databases/{kb_id}/eval/{run_id}")
async def get_evaluation_run(kb_id: str, run_id: str, uid: str = Depends(require_uid)):
    try:
        run = await eval_run_service.get_evaluation_run(uid=uid, kb_id=kb_id, run_id=run_id)
    except PermissionError as e:
        raise HTTPException(status_code=404, detail=str(e)) from e
    if run is None:
        raise HTTPException(status_code=404, detail="Evaluation run not found")
    return run

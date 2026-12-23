from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from vazhi.storage.postgres.models import KnowledgeDocument


class KnowledgeDocumentRepository:
    def __init__(self, db: AsyncSession):
        self.db = db

    async def create(self, *, kb_id: str, doc_id: str, filename: str) -> KnowledgeDocument:
        doc = KnowledgeDocument(kb_id=kb_id, doc_id=doc_id, filename=filename)
        self.db.add(doc)
        await self.db.flush()
        return doc

    async def get_by_doc_id(self, kb_id: str, doc_id: str) -> KnowledgeDocument | None:
        result = await self.db.execute(
            select(KnowledgeDocument).where(
                KnowledgeDocument.kb_id == kb_id,
                KnowledgeDocument.doc_id == doc_id,
            )
        )
        return result.scalar_one_or_none()

    async def list_by_kb(self, kb_id: str) -> list[KnowledgeDocument]:
        result = await self.db.execute(
            select(KnowledgeDocument)
            .where(KnowledgeDocument.kb_id == kb_id)
            .order_by(KnowledgeDocument.created_at.desc())
        )
        return list(result.scalars().all())

    async def update(self, kb_id: str, doc_id: str, *, filename: str | None = None) -> KnowledgeDocument | None:
        doc = await self.get_by_doc_id(kb_id, doc_id)
        if doc is None:
            return None
        if filename is not None:
            doc.filename = filename
        await self.db.flush()
        return doc

    async def delete(self, kb_id: str, doc_id: str) -> bool:
        doc = await self.get_by_doc_id(kb_id, doc_id)
        if doc is None:
            return False
        await self.db.delete(doc)
        await self.db.flush()
        return True

    async def delete_by_kb(self, kb_id: str) -> int:
        result = await self.db.execute(delete(KnowledgeDocument).where(KnowledgeDocument.kb_id == kb_id))
        await self.db.flush()
        return int(result.rowcount or 0)

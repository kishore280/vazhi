from __future__ import annotations

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from vazhi.storage.postgres.models import Attachment, Conversation, Message


class ConversationRepository:
    def __init__(self, db:AsyncSession):
        self.db = db

    async def lock_by_thread_id(self, thread_id: str) -> Conversation | None:
        result = await self.db.execute(
            select(Conversation).where(Conversation.thread_id == thread_id).with_for_update() #idhu use pannuna otehrs cant touch hence lock
        )
        return result.scalar_one_or_none()

    async def get_by_thread_id(self, thread_id:str) -> Conversation | None:
        result = await self.db.execute(
            select(Conversation).where(Conversation.thread_id == thread_id)
        )
        return result.scalar_one_or_none()

    async def get_or_create(
        self, *, thread_id: str, uid: str, agent_slug: str, title: str | None = None #why therlaa
    ) -> Conversation:
        existing = await self.lock_by_thread_id(thread_id)
        if existing:
            return existing
        conversation = Conversation(thread_id=thread_id, uid=str(uid), agent_slug=agent_slug, title=title)
        self.db.add(conversation)
        await self.db.flush() # id irukaadhu so cant commit nu claude said need to see whaattt
        return conversation

    async def list_by_uid(self, uid: str, limit: int = 40) -> list[dict]:
        result = await self.db.execute(
            select(Conversation)
            .where(Conversation.uid == str(uid))
            .order_by(Conversation.updated_at.desc(), Conversation.id.desc())
            .limit(limit)
        )
        conversations = list(result.scalars().all())
        if not conversations:
            return []

        conv_ids = [c.id for c in conversations]
        msg_result = await self.db.execute(
            select(Message.conversation_id, Message.role, Message.content)
            .where(Message.conversation_id.in_(conv_ids))
            .order_by(Message.created_at.asc(), Message.id.asc())
        )
        first_user_msg: dict[int, str] = {}
        msg_count: dict[int, int] = {}
        for conv_id, role, content in msg_result.all():
            msg_count[conv_id] = msg_count.get(conv_id, 0) + 1
            if role == "user" and conv_id not in first_user_msg and content:
                cleaned = " ".join(content.strip().split())
                if len(cleaned) > 48:
                    cleaned = cleaned[:48].rsplit(" ", 1)[0].rstrip(".,;:!?-") + "…"
                first_user_msg[conv_id] = cleaned

        items = []
        for c in conversations:
            data = c.to_dict()
            data["title"] = c.title or first_user_msg.get(c.id) or "New chat"
            data["message_count"] = msg_count.get(c.id, 0)
            items.append(data)
        return items

class MessageRepository:
    def __init__(self, db: AsyncSession):
        self.db = db

    async def create(
        self,
        *,
        conversation_id: int,
        role: str,
        content: str,
        request_id: str | None = None,
        extra_metadata: dict | None = None,
    ) -> Message:
        message = Message(
            conversation_id=conversation_id,
            role=role,
            content=content,
            request_id=request_id,
            extra_metadata=extra_metadata,
        )
        self.db.add(message)
        await self.db.flush() # eadho irkuu
        return message

    async def list_by_conversation(self, conversation_id: int) -> list[Message]:
        result = await self.db.execute(
            select(Message)
            .where(Message.conversation_id == conversation_id)
            .order_by(Message.created_at.asc(), Message.id.asc())
        )
        return list(result.scalars().all())

    async def get(self, message_id: int) -> Message | None:
        return await self.db.get(Message, message_id)


class AttachmentRepository:
    def __init__(self, db: AsyncSession):
        self.db = db

    async def create(
        self, *, message_id: int, filename: str, content_type: str | None, size_bytes: int, minio_object_key: str
    ) -> Attachment:
        attachment = Attachment(
            message_id=message_id,
            filename=filename,
            content_type=content_type,
            size_bytes=size_bytes,
            minio_object_key=minio_object_key,
        )
        self.db.add(attachment)
        await self.db.flush()
        return attachment

    async def get(self, attachment_id: int) -> Attachment | None:
        return await self.db.get(Attachment, attachment_id)


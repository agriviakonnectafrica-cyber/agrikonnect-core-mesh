# -*- coding: utf-8 -*-
"""Génère les contrats de l'addendum CORE-COM-ADD-01 (statut PROPOSED).

Produit, de façon déterministe (même entrée = mêmes octets) :
  * CORE-API-CONTRACTS-ADD-COM-01/openapi/core-com-01.openapi.yaml
      OpenAPI 3.1 des 53 chemins / 63 opérations de la communication ;
  * CORE-EVENT-CONTRACTS-ADD-COM-01/ : catalogue, schéma de catalogue dérivé,
      définitions de payloads, 7 schémas d'événements comm.*.v1, 7 exemples
      et les cas négatifs.

Source de vérité des formes : les schémas Zod des routes de l'atelier
« message-appel-ofline, push » (backend/src/modules/*/*.routes.js), retranscrits
ici à l'identique (bornes, motifs, énumérations), puis réconciliés avec les corps
qu'envoie l'adaptateur V1 `CoreMeshCommClient` (voir l'addendum API, § 4).

Aucun fichier scellé n'est écrit : seuls les dossiers de CORE-COM-ADD-01 le sont.
Usage : uv run --with PyYAML==6.0.4 python tools/generate_add_com_01.py
"""
from copy import deepcopy
from pathlib import Path
import json

import yaml

ICI = Path(__file__).resolve().parent
RACINE = ICI.parent                      # contracts/CORE-COM-ADD-01
CONTRATS = RACINE.parent                 # contracts/
API_DIR = RACINE / "CORE-API-CONTRACTS-ADD-COM-01"
EVT_DIR = RACINE / "CORE-EVENT-CONTRACTS-ADD-COM-01"
CANON_EVT = CONTRATS / "CORE-EVENT-CONTRACTS-001"   # lu, jamais écrit
BASE_ID = "https://schemas.agrikonnect.invalid/core-mesh/events/v1"
STATUT = "PROPOSED"

# ---------------------------------------------------------------------------
# Briques de schéma réutilisables (JSON Schema 2020-12, dialecte OpenAPI 3.1)
# ---------------------------------------------------------------------------
UUIDV7_RE = "^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$"
E164_RE = r"^\+[1-9]\d{6,14}$"
LOCAL_TEMP_ID_RE = "^[A-Za-z0-9_-]+$"
SUJET_RE = r"^V(10|[1-9])\.[A-Z][A-Z0-9_]{1,39}$"
HEURE_RE = "^([01]\\d|2[0-3]):[0-5]\\d$"


def chaine(mini=None, maxi=None, motif=None, **autres):
    """Chaîne bornée ; reproduit z.string().min().max().regex()."""
    s = {"type": "string"}
    if mini is not None:
        s["minLength"] = mini
    if maxi is not None:
        s["maxLength"] = maxi
    if motif:
        s["pattern"] = motif
    s.update(autres)
    return s


def nullable(schema):
    """Ajoute null aux types admis (z.nullable())."""
    s = deepcopy(schema)
    t = s.get("type")
    if isinstance(t, str):
        s["type"] = [t, "null"]
    elif isinstance(t, list) and "null" not in t:
        s["type"] = t + ["null"]
    return s


def objet(props, requis=(), strict=True, **autres):
    """Objet ; strict=True reproduit z.object().strict() (additionalProperties: false)."""
    s = {"type": "object", "properties": props}
    if requis:
        s["required"] = list(requis)
    if strict:
        s["additionalProperties"] = False
    s.update(autres)
    return s


def tableau(items, mini=None, maxi=None, **autres):
    s = {"type": "array", "items": items}
    if mini is not None:
        s["minItems"] = mini
    if maxi is not None:
        s["maxItems"] = maxi
    s.update(autres)
    return s


def entier(mini=None, maxi=None, **autres):
    s = {"type": "integer"}
    if mini is not None:
        s["minimum"] = mini
    if maxi is not None:
        s["maximum"] = maxi
    s.update(autres)
    return s


def ref(nom):
    return {"$ref": f"#/components/schemas/{nom}"}


UUID = {"type": "string", "format": "uuid"}
UUIDV7 = {"type": "string", "format": "uuid", "pattern": UUIDV7_RE}
INSTANT = {"type": "string", "format": "date-time"}
ORG_ID = chaine(1, 128)
CANAL_COMM = {"type": "string", "enum": ["IN_APP", "PUSH", "SMS"]}
CANAL_PREF = {"type": "string", "enum": ["IN_APP", "EMAIL", "PUSH", "SMS"]}
STATUT_SMS = {"type": "string", "enum": ["QUEUED_LOCALLY", "QUEUED", "SENT", "DELIVERED", "UNDELIVERED", "FAILED", "UNKNOWN"]}

# ---------------------------------------------------------------------------
# Schémas de composants : corps de requête (fidèles aux Zod) et ressources
# ---------------------------------------------------------------------------
SCHEMAS = {
    "UuidV7": deepcopy(UUIDV7) | {"description": "UUIDv7 canonique en minuscules, généré par CORE-MESH."},
    "Uuid": deepcopy(UUID) | {"description": "UUID (identifiant de personne V1 / Supabase Auth)."},
    "Timestamp": deepcopy(INSTANT) | {"description": "Instant RFC 3339 en UTC."},
    "OrganizationRef": deepcopy(ORG_ID) | {"description": "Identifiant logique d'organisation V1 (sans clé étrangère)."},
    # Enveloppes CDC A.5 consommées par les clients Web et Mobile existants (D-COM-02).
    "SuccessEnvelope": objet({
        "success": {"const": True},
        "message": {"type": "string"},
        "data": {},
        "meta": objet({
            "page": entier(1), "limit": entier(1), "total": entier(0), "totalPages": entier(0),
            "hasMore": {"type": "boolean"}, "nextCursor": nullable({"type": "string"}), "count": entier(0),
        }, strict=False),
    }, ["success", "data"], strict=False),
    "ErrorDetail": objet({"field": {"type": "string"}, "code": {"type": "string"}, "message": {"type": "string"}}, strict=False),
    "ErrorEnvelope": objet({
        "success": {"const": False},
        "message": {"type": "string"},
        "code": {"type": "string"},
        "errors": tableau(ref("ErrorDetail")),
        "requestId": {"type": "string"},
    }, ["success", "message"], strict=False),

    # ---------------- Corps de requête (retranscription des Zod) -------------
    "RegisterPushDevice": objet({
        "provider": {"type": "string", "enum": ["FCM", "APNS", "APNS_VOIP"]},
        "token": chaine(32, 4096, writeOnly=True, description="Jeton FCM/APNs : écrit seulement, jamais renvoyé ni journalisé (seule l'empreinte SHA-256 et les 6 derniers caractères le sont)."),
        "installationId": chaine(8, 128, "^[A-Za-z0-9._:-]+$"),
        "appVersion": chaine(maxi=40),
        "locale": {"type": "string", "enum": ["fr", "en"]},
    }, ["provider", "token", "installationId"]),
    "RegisterFcmToken": objet({
        "token": chaine(32, 4096, writeOnly=True),
        "platform": {"type": "string", "enum": ["android", "ios"]},
        "installationId": chaine(8, 128, "^[A-Za-z0-9._:-]+$"),
        "appVersion": chaine(maxi=40),
        "locale": {"type": "string", "enum": ["fr", "en"]},
    }, ["token", "platform"], deprecated=True,
        description="Forme historique (FCM seul). Conservée pour les clients Mobile existants ; préférer POST /me/push-devices."),
    "SendTestNotification": objet({
        "title": chaine(1, 120),
        "body": chaine(1, 500),
        "data": {"type": "object", "maxProperties": 20,
                 "propertyNames": {"minLength": 1, "maxLength": 64, "not": {"pattern": "^(from|notification|message_type|collapse_key)$|^(google|gcm)"}},
                 "additionalProperties": {"type": ["string", "number", "boolean"], "maxLength": 1000}},
        "userId": UUID,
    }),
    "NotificationPreferencesUpdate": objet({
        "preferences": tableau(objet({
            "type": chaine(2, 80), "channel": CANAL_PREF, "enabled": {"type": "boolean"},
        }, ["type", "channel", "enabled"]), 1, 100),
    }, ["preferences"]),
    "BlockUser": objet({"userId": UUID}, ["userId"]),
    "StartConversation": objet({
        "subjectType": {"type": "string", "enum": ["DIRECT", "GROUP"]},
        "subjectId": chaine(10, 80),
        "participantOrgIds": tableau(chaine(10, 60), maxi=5, default=[]),
        "targetUserId": UUID,
        "firstMessage": chaine(maxi=3000),
    }, ["subjectType", "subjectId"], strict=False,
        description="Discussion directe (y compris entre indépendants sans organisation via targetUserId) ou groupe. Règle : participantOrgIds non vide OU targetUserId présent.",
        anyOf=[{"required": ["targetUserId"]}, {"properties": {"participantOrgIds": {"minItems": 1}}, "required": ["participantOrgIds"]}]),
    "CreateGroup": objet({
        "name": chaine(2, 100), "description": chaine(maxi=300),
        "participantOrgIds": tableau(chaine(10, 60), 1, 30),
    }, ["name", "participantOrgIds"], strict=False),
    "AddGroupMember": objet({"organizationId": chaine(10, 60)}, ["organizationId"], strict=False),
    "AttachmentUploadRequest": objet({
        "filename": chaine(1, 200),
        "mimeType": chaine(3, 120, description="Type MIME déclaré ; tout type video/* est refusé (pièces jointes sans vidéo)."),
        "sizeBytes": entier(1),
        "kind": {"type": "string", "enum": ["IMAGE", "AUDIO", "DOCUMENT"]},
        "conversationId": chaine(1, 60),
    }, ["mimeType", "sizeBytes"]),
    "DeltaSyncRequest": objet({
        "lastPulledAt": entier(0, default=0, description="Horodatage serveur (ms) du dernier tirage ; 0 = premier tirage."),
        "roomIds": tableau(chaine(1, 60), maxi=200),
    }, strict=False),
    "PostMessage": objet({
        "body": chaine(1, 3000),
        "attachments": tableau(chaine(maxi=500), maxi=5, default=[]),
        "localTempId": chaine(20, 40, LOCAL_TEMP_ID_RE, description="Identifiant local du client hors ligne : un renvoi avec la même valeur rejoue le message existant (aucun doublon)."),
    }, ["body"], strict=False),
    "BlockConversation": objet({"reason": chaine(5, 500)}, ["reason"], strict=False),
    "StartCall": objet({
        "conversationId": chaine(10, 60),
        "inviteeUserIds": tableau(UUID, 1, 49),
    }, ["conversationId", "inviteeUserIds"]),
    "MediaUploadRequest": objet({"mimeType": chaine(3, 120), "sizeBytes": entier(1)}, ["mimeType", "sizeBytes"]),
    "PublishStatus": objet({
        "kind": {"type": "string", "enum": ["TEXT", "IMAGE", "AUDIO"]},
        "text": chaine(maxi=1400, description="Texte (700 caractères après normalisation)."),
        "backgroundColor": chaine(motif="^#[0-9A-Fa-f]{6}$"),
        "font": {"type": "string", "enum": ["SANS", "SERIF", "MONO", "MANUSCRITE"]},
        "mediaKey": chaine(maxi=500),
        "mediaMimeType": chaine(maxi=120, description="image/* ou audio/* ; video/* refusé."),
        "durationMs": entier(1, 60000),
        "caption": chaine(maxi=600, description="Légende (300 caractères après normalisation)."),
        "privacy": {"type": "string", "enum": ["ALL_CONTACTS", "SELECTED"]},
        "audienceOrgIds": tableau(chaine(1, 60), maxi=256),
        "localTempId": chaine(20, 40, LOCAL_TEMP_ID_RE),
    }, ["kind"]),
    "CommProfileUpdate": objet({
        "displayName": nullable(chaine(maxi=60)),
        "avatarKey": nullable(chaine(maxi=500)),
        "mood": nullable(chaine(maxi=80)),
        "visibility": objet({
            "lastSeen": {"type": "string", "enum": ["EVERYONE", "CONTACTS", "NOBODY"]},
            "readReceipts": {"type": "boolean"},
            "statusPrivacy": {"type": "string", "enum": ["ALL_CONTACTS", "SELECTED"]},
            "statusAudienceOrgIds": tableau(chaine(1, 60), maxi=256),
        }),
        "quietHours": objet({
            "enabled": {"type": "boolean"},
            "start": chaine(motif=HEURE_RE), "end": chaine(motif=HEURE_RE),
            "timezone": chaine(3, 64),
        }),
    }),
    "SmsConsentRequest": objet({"purpose": chaine(1, 40), "noticeVersion": chaine(1, 80)}, strict=False),
    "SmsTestSend": objet({"phone": chaine(motif=E164_RE), "body": chaine(1, 480), "purpose": chaine(1, 40)}, ["phone", "body"], strict=False),
    "TwilioStatusCallback": objet({
        "MessageSid": chaine(1, 64), "MessageStatus": chaine(1, 40),
        "ErrorCode": {"type": ["string", "integer"]}, "ErrorMessage": {"type": "string"},
    }, ["MessageSid", "MessageStatus"], strict=False,
        description="Rappel de statut Twilio (form-urlencoded ou JSON) ; authentifié par X-Twilio-Signature."),
    "LiveKitWebhookEvent": objet({
        "event": {"type": "string", "examples": ["room_finished", "participant_joined", "participant_left"]},
        "id": {"type": "string"}, "room": {"type": "object"}, "participant": {"type": "object"},
    }, ["event"], strict=False, description="Événement LiveKit signé (JWT en en-tête Authorization, vérifié par WebhookReceiver)."),

    # ------------- Corps d'intégration inter-blocs (contrat unifié, § 4) ------
    "IntegrationConversationRequest": objet({
        "subjectType": chaine(motif=SUJET_RE, description="Sujet préfixé par la version propriétaire : V1.COOPERATIVE, V2.ORDER, V7.SHIPMENT…"),
        "subjectId": ORG_ID,
        "participantOrgIds": tableau(ORG_ID, 1, 20, uniqueItems=True),
        "initiatorUserId": nullable(UUID),
    }, ["subjectType", "subjectId", "participantOrgIds"],
        description="Ouverture idempotente : un même (subjectType, subjectId) ouvre UNE seule conversation. Au moins deux parties distinctes (organisations, ou une organisation et l'initiateur)."),
    "IntegrationNotificationRequest": objet({
        "userIds": tableau(UUID, 1, 1000, uniqueItems=True),
        "type": chaine(motif="^[A-Za-z][A-Za-z0-9_]*([.:][A-Za-z0-9_]+)*$", maxLength=80),
        "title": chaine(1, 160),
        "body": nullable(chaine(maxi=1000)),
        "channels": tableau(CANAL_COMM, 1, 3, uniqueItems=True, default=["IN_APP"]),
        "link": nullable(chaine(maxi=200, motif="^/(?!/)[A-Za-z0-9/_?=&.-]*$")),
        "organizationIds": tableau(ORG_ID, maxi=20),
        "payload": nullable({"type": "object", "maxProperties": 20,
                             "additionalProperties": {"type": ["string", "number", "boolean", "null"]}}),
        "push": nullable(objet({
            "genre": {"type": "string", "enum": ["NOTIFICATION", "APPEL_ENTRANT", "APPEL_TERMINE"]},
            "ttlSecondes": entier(0, 2419200), "collapseId": chaine(1, 64),
        })),
        "dedupeKey": nullable(chaine(1, 200)),
    }, ["userIds", "type", "title", "channels"],
        description="Notification vers N personnes (in-app, push, SMS). L'e-mail reste en V1. Les préférences, heures silencieuses et le consentement SMS sont appliqués par CORE-MESH."),
    "IntegrationSmsRequest": objet({
        "userId": nullable(UUID),
        "phone": nullable(chaine(motif=E164_RE)),
        "text": chaine(1, 480),
        "purpose": {"type": "string", "enum": ["ALERT", "OTP", "GENERIC"], "default": "GENERIC"},
        "organizationIds": tableau(ORG_ID, maxi=20),
    }, ["text"],
        description="SMS vers une personne de l'annuaire (userId) ; un numéro explicite n'est admis que pour purpose=OTP (vérification du téléphone, jamais journalisé en clair).",
        anyOf=[{"required": ["userId"], "properties": {"userId": UUID}},
               {"required": ["phone", "purpose"], "properties": {"phone": chaine(motif=E164_RE), "purpose": {"const": "OTP"}}}]),
    "DirectoryOrganization": objet({
        "id": ORG_ID, "name": chaine(1, 200), "type": chaine(maxi=60), "slug": chaine(maxi=120),
        "countryCode": nullable(chaine(2, 2, "^[A-Za-z]{2}$")), "province": nullable(chaine(maxi=120)),
        "publicProfile": {"type": "boolean"}, "active": {"type": "boolean"},
        "status": {"type": "string", "enum": ["ACTIVE", "SUSPENDED", "DELETED"]},
    }, ["id", "name"]),
    "DirectoryMembership": objet({
        "organizationId": ORG_ID,
        "roles": tableau(chaine(1, 60), maxi=30, default=[]),
        "permissions": tableau(chaine(1, 60), maxi=30),
    }, ["organizationId"]),
    "DirectoryUser": objet({
        "id": UUID, "firstName": nullable(chaine(maxi=100)), "lastName": nullable(chaine(maxi=100)),
        "phone": nullable(chaine(motif=E164_RE)), "phoneVerified": {"type": "boolean"},
        "emailVerified": {"type": "boolean"}, "locale": chaine(2, 10), "countryCode": nullable(chaine(2, 2)),
        "avatarUrl": nullable(chaine(maxi=500, format="uri")),
        "status": {"type": "string", "enum": ["ACTIVE", "SUSPENDED", "DELETED"]},
        "memberships": tableau(ref("DirectoryMembership"), maxi=50, default=[]),
    }, ["id"], description="Fiche minimale : jamais d'e-mail."),
    "IntegrationDirectoryRequest": objet({
        "full": {"type": "boolean", "default": False, "description": "true = instantané complet (les absents passent inactifs)."},
        "organizations": tableau(ref("DirectoryOrganization"), maxi=500, default=[]),
        "users": tableau(ref("DirectoryUser"), maxi=500, default=[]),
    }, description="Projection idempotente de l'annuaire V1. Au moins une fiche.",
        anyOf=[{"properties": {"organizations": {"minItems": 1}}, "required": ["organizations"]},
               {"properties": {"users": {"minItems": 1}}, "required": ["users"]}]),

    # ---------------- Ressources renvoyées (forme minimale garantie) ---------
    "Health": objet({"status": {"const": "ok"}, "module": {"type": "string"}, "version": {"type": "string"},
                     "uptime": entier(0), "timestamp": INSTANT}, ["status"], strict=False),
    "CommSession": objet({
        "user": objet({"id": UUID, "firstName": {"type": "string"}, "lastName": {"type": "string"},
                       "locale": {"type": "string"}, "organizations": tableau({"type": "object"})}, ["id"], strict=False),
        "activeOrganizationId": nullable({"type": "string"}),
        "permissions": tableau({"type": "string"}),
    }, ["user", "permissions"], strict=False),
    "PushDevice": objet({
        "id": UUIDV7, "provider": {"type": "string", "enum": ["FCM", "APNS", "APNS_VOIP"]},
        "platform": {"type": "string", "enum": ["ANDROID", "IOS"]},
        "tokenSuffix": chaine(maxi=6, description="6 derniers caractères seulement ; le jeton n'est jamais renvoyé."),
        "installationId": {"type": "string"}, "appVersion": nullable({"type": "string"}),
        "lastSeenAt": INSTANT, "createdAt": INSTANT,
    }, ["id", "provider", "installationId"], strict=False),
    "Notification": objet({
        "id": UUIDV7, "type": {"type": "string"}, "title": {"type": "string"}, "body": nullable({"type": "string"}),
        "channel": CANAL_PREF, "payload": nullable({"type": "object"}), "readAt": nullable(INSTANT), "createdAt": INSTANT,
    }, ["id", "type", "title", "createdAt"], strict=False),
    "NotificationPreference": objet({"type": {"type": "string"}, "channel": CANAL_PREF, "enabled": {"type": "boolean"}},
                                    ["type", "channel", "enabled"], strict=False),
    "PushDispatchSummary": objet({"sent": entier(0), "failed": entier(0), "revoked": entier(0), "skipped": entier(0)}, strict=False),
    "Block": objet({"userId": UUID, "createdAt": INSTANT, "replayed": {"type": "boolean"}}, ["userId"], strict=False),
    "Conversation": objet({
        "id": UUIDV7, "subjectType": {"type": "string"}, "subjectId": {"type": "string"},
        "participantOrgIds": tableau({"type": "string"}),
        "status": {"type": "string", "enum": ["OPEN", "ARCHIVED", "BLOCKED"]},
        "createdAt": INSTANT, "updatedAt": INSTANT,
        "partial": {"type": "boolean"}, "reused": {"type": "boolean"},
    }, ["id", "subjectType", "status"], strict=False),
    "Message": objet({
        "id": UUIDV7, "conversationId": UUIDV7, "senderId": UUID, "senderOrgId": nullable({"type": "string"}),
        "body": {"type": "string"}, "attachments": tableau({"type": "string"}), "readBy": tableau(UUID),
        "localTempId": nullable({"type": "string"}), "replayed": {"type": "boolean"}, "createdAt": INSTANT,
    }, ["id", "conversationId", "body", "createdAt"], strict=False,
        description="Le client hors ligne rapproche son message local par localTempId (D-COM-03)."),
    "UploadTarget": objet({"uploadUrl": chaine(format="uri"), "key": {"type": "string"},
                           "expiresInSeconds": entier(1), "headers": {"type": "object"}}, ["uploadUrl", "key"], strict=False,
                          description="URL présignée de dépôt (stockage objet) ; les credentials viennent de Vault."),
    "SyncResult": objet({
        "created": tableau({"type": "object"}), "updated": tableau({"type": "object"}), "deleted": tableau({"type": "string"}),
        "serverTimestamp": entier(0), "hasMore": {"type": "boolean"},
    }, ["created", "updated", "deleted", "serverTimestamp", "hasMore"], strict=False),
    "CallSession": objet({
        "id": UUIDV7, "conversationId": UUIDV7, "kind": {"type": "string", "enum": ["DIRECT", "GROUP"]},
        "media": {"const": "AUDIO"},
        "status": {"type": "string", "enum": ["RINGING", "ACTIVE", "ENDED", "CANCELLED", "DECLINED", "MISSED"]},
        "ringExpiresAt": INSTANT, "startedAt": nullable(INSTANT), "endedAt": nullable(INSTANT),
        "participants": tableau({"type": "object"}),
    }, ["id", "conversationId", "kind", "status"], strict=False),
    "CallToken": objet({
        "url": chaine(format="uri", description="URL du serveur LiveKit."),
        "token": {"type": "string", "readOnly": True, "description": "JWT LiveKit de courte durée, propre au participant : canPublishSources = [microphone] uniquement (ni caméra, ni partage d'écran), canPublishData = false."},
        "expiresInSeconds": entier(1),
        "audioOnly": {"const": True},
    }, ["url", "token", "expiresInSeconds", "audioOnly"], strict=False),
    "CallConfig": objet({"enabled": {"type": "boolean"}, "audioOnly": {"const": True}}, strict=False),
    "Status": objet({
        "id": UUIDV7, "kind": {"type": "string", "enum": ["TEXT", "IMAGE", "AUDIO"]},
        "privacy": {"type": "string", "enum": ["ALL_CONTACTS", "SELECTED"]},
        "createdAt": INSTANT, "expiresAt": INSTANT, "replayed": {"type": "boolean"},
    }, ["id", "kind", "createdAt", "expiresAt"], strict=False,
        description="expiresAt = createdAt + 24 h, garanti par une contrainte CHECK en base."),
    "CommProfile": objet({
        "userId": UUID, "displayName": nullable({"type": "string"}), "avatarUrl": nullable({"type": "string"}),
        "mood": nullable({"type": "string"}),
        "visibility": objet({"lastSeen": {"type": "string", "enum": ["EVERYONE", "CONTACTS", "NOBODY"]},
                             "readReceipts": {"type": "boolean"}}, strict=False),
        "quietHours": objet({"enabled": {"type": "boolean"}, "start": nullable({"type": "string"}),
                             "end": nullable({"type": "string"}), "timezone": nullable({"type": "string"})}, strict=False),
        "push": {"type": "object"}, "sms": {"type": "object"},
    }, ["userId"], strict=False,
        description="Profil de communication, distinct de l'identité légale V1 ; agrège l'état Push et SMS."),
    "SmsConsent": objet({"purpose": {"type": "string"}, "status": {"type": "string", "enum": ["GRANTED", "WITHDRAWN"]},
                         "grantedAt": INSTANT, "withdrawnAt": nullable(INSTANT)}, ["purpose", "status"], strict=False),
    "SmsMessage": objet({"id": UUIDV7, "status": STATUT_SMS, "purpose": {"type": "string"}, "segments": entier(1),
                         "phoneMasked": {"type": "string"}, "createdAt": INSTANT}, ["id", "status"], strict=False,
                        description="Le numéro est masqué en lecture (ex. +2438******78)."),
    "SmsTestSendResult": objet({"sent": {"type": "boolean"}, "skipReason": nullable({"type": "string"}),
                                "deliveryConfirmed": {"type": "boolean"}}, ["sent"], strict=False),
    "WebhookAck": objet({"applied": {"type": "boolean"}, "status": {"type": "string"}, "reason": {"type": "string"}}, strict=False),
    "IntegrationConversationResult": objet({"id": UUIDV7, "conversationId": UUIDV7, "created": {"type": "boolean"}},
                                           ["conversationId", "created"], strict=False,
                                           description="id et conversationId portent la même valeur (compatibilité de l'adaptateur V1)."),
    "IntegrationNotificationResult": objet({
        "created": entier(0),
        "accepted": tableau(objet({"userId": UUID, "channel": CANAL_COMM, "notificationId": UUIDV7}, ["userId", "channel"], strict=False)),
    }, ["created"], strict=False),
    "IntegrationSmsResult": objet({"id": nullable(UUIDV7), "sent": {"type": "boolean"}, "skipReason": nullable({"type": "string"})},
                                  ["sent"], strict=False),
    "IntegrationDirectoryResult": objet({"imported": objet({"organizations": entier(0), "users": entier(0), "memberships": entier(0)}, strict=False)},
                                        ["imported"], strict=False),
}

# ---------------------------------------------------------------------------
# Paramètres et réponses communs
# ---------------------------------------------------------------------------
PARAMETRES = {
    "OrganizationId": {"name": "X-Organization-Id", "in": "header", "required": False,
                       "description": "Organisation active (contexte V1). CORE-MESH vérifie l'adhésion dans son annuaire ; sinon 404.",
                       "schema": ORG_ID},
    "IdempotencyKeyOptional": {"name": "Idempotency-Key", "in": "header", "required": False,
                               "description": "Facultatif : rejoue la réponse d'une création déjà traitée (réseau mobile instable).",
                               "schema": chaine(8, 255)},
    "IdempotencyKeyRequired": {"name": "Idempotency-Key", "in": "header", "required": True,
                               "description": "Obligatoire sur l'intégration inter-blocs : même clé = même effet, réponse rejouée.",
                               "schema": chaine(8, 255)},
    "CorrelationHeader": {"name": "X-Correlation-Id", "in": "header", "required": False,
                          "description": "Corrélation de bout en bout (propagée dans les événements comm.*).",
                          "schema": UUID},
    "Page": {"name": "page", "in": "query", "required": False, "schema": entier(1, default=1)},
    "Limit100": {"name": "limit", "in": "query", "required": False, "schema": entier(1, 100, default=20)},
}

ERREURS = {
    "400": ("BadRequest", "Requête invalide (validation)."),
    "401": ("Unauthorized", "Identité absente ou invalide."),
    "403": ("Forbidden", "Permission ou portée insuffisante."),
    "404": ("NotFound", "Ressource absente ou hors de l'organisation active (isolation)."),
    "409": ("Conflict", "Conflit d'état ou d'idempotence."),
    "413": ("PayloadTooLarge", "Corps trop volumineux."),
    "422": ("UnprocessableEntity", "Règle métier non satisfaite."),
    "429": ("TooManyRequests", "Limite de débit atteinte."),
    "503": ("ServiceUnavailable", "Dépendance indisponible (IDENTITY_UNAVAILABLE, fournisseur…)."),
}
REPONSES = {nom: {"description": desc, "content": {"application/json": {"schema": ref("ErrorEnvelope")}}}
            for _, (nom, desc) in ERREURS.items()}

# ---------------------------------------------------------------------------
# Les 63 opérations. auth : public | user | user_tenant | service:<op> | twilio | livekit
# idem : none | optional | required
# ---------------------------------------------------------------------------
P_ID_10_60 = ("id", chaine(10, 60))
P_ID_UUID = ("id", UUID)


def op(methode, chemin, operation_id, tag, resume, auth, permission=None, idem="none", chemin_params=(),
       requete=None, corps=None, statut="200", donnees=None, liste=False, autres_statuts=(), description=""):
    return dict(methode=methode, chemin=chemin, operation_id=operation_id, tag=tag, resume=resume, auth=auth,
                permission=permission, idem=idem, chemin_params=list(chemin_params), requete=requete or [],
                corps=corps, statut=statut, donnees=donnees, liste=liste, autres_statuts=list(autres_statuts),
                description=description)


Q_CONV = [("conversationId", chaine(10, 60), True)]
OPERATIONS = [
    op("get", "/api/v1/health", "getHealth", "Santé", "État du module de communication", "public", donnees="Health"),
    op("get", "/api/v1/me", "getCommSession", "Session", "Session de communication (IdentityContext + permissions)", "user_tenant", donnees="CommSession",
       description="Écho de l'IdentityContext résolu (jeton V1 validé) et des permissions de communication. Aucune donnée d'identité n'est stockée hors de l'annuaire de communication."),
    # Push
    op("get", "/api/v1/me/push-devices", "listPushDevices", "Push", "Lister mes appareils Push", "user", donnees="PushDevice", liste=True),
    op("post", "/api/v1/me/push-devices", "registerPushDevice", "Push", "Enregistrer un appareil Push (FCM, APNs, VoIP)", "user", corps="RegisterPushDevice", statut="201", donnees="PushDevice"),
    op("delete", "/api/v1/me/push-devices/{id}", "removePushDevice", "Push", "Retirer un appareil Push", "user", chemin_params=[P_ID_10_60], donnees="PushDevice"),
    # Notifications
    op("get", "/api/v1/notifications", "listNotifications", "Notifications", "Lister mes notifications", "user", "notifications.read",
       requete=[("page", entier(1, default=1), False), ("limit", entier(1, 100, default=20), False), ("unread", {"type": "string", "enum": ["true", "false"]}, False)],
       donnees="Notification", liste=True),
    op("post", "/api/v1/notifications/read-all", "markAllNotificationsRead", "Notifications", "Tout marquer comme lu", "user", "notifications.write"),
    op("post", "/api/v1/notifications/{id}/read", "markNotificationRead", "Notifications", "Marquer une notification comme lue", "user", "notifications.write",
       chemin_params=[("id", chaine(5, 60))], donnees="Notification"),
    op("get", "/api/v1/notifications/preferences", "getNotificationPreferences", "Notifications", "Lire mes préférences granulaires", "user", "notifications.read",
       donnees="NotificationPreference", liste=True),
    op("put", "/api/v1/notifications/preferences", "setNotificationPreferences", "Notifications", "Enregistrer mes préférences granulaires", "user", "notifications.write",
       corps="NotificationPreferencesUpdate", donnees="NotificationPreference", liste=True),
    op("post", "/api/v1/notifications/register-token", "registerFcmToken", "Push", "Enregistrer un jeton FCM (forme historique)", "user", corps="RegisterFcmToken", statut="201", donnees="PushDevice"),
    op("post", "/api/v1/notifications/send-test", "sendTestNotification", "Push", "Envoyer une notification de test à mes appareils", "user", corps="SendTestNotification", donnees="PushDispatchSummary"),
    # Messagerie : blocages
    op("get", "/api/v1/messaging/blocks", "listBlocks", "Messagerie", "Lister les personnes que j'ai bloquées", "user", "messages.read",
       requete=[("page", entier(1, default=1), False), ("limit", entier(1, 100, default=50), False)], donnees="Block", liste=True),
    op("post", "/api/v1/messaging/blocks", "blockUser", "Messagerie", "Bloquer une personne", "user_tenant", "messages.write", corps="BlockUser", statut="201", donnees="Block", autres_statuts=["200"]),
    op("delete", "/api/v1/messaging/blocks/{userId}", "unblockUser", "Messagerie", "Débloquer une personne", "user_tenant", "messages.write",
       chemin_params=[("userId", chaine(1, 60))], donnees="Block"),
    # Messagerie : conversations
    op("post", "/api/v1/messaging/conversations", "startConversation", "Messagerie", "Ouvrir une discussion directe ou de groupe", "user_tenant", "messages.write",
       idem="optional", corps="StartConversation", statut="201", donnees="Conversation", autres_statuts=["200"]),
    op("get", "/api/v1/messaging/conversations", "listConversations", "Messagerie", "Lister mes conversations", "user_tenant", "messages.read",
       requete=[("page", entier(1, default=1), False), ("limit", entier(1, 100, default=20), False)], donnees="Conversation", liste=True),
    op("get", "/api/v1/messaging/contacts", "listContacts", "Messagerie", "Annuaire des contacts joignables", "user_tenant", "messages.read",
       requete=[("q", chaine(maxi=100), False)]),
    op("post", "/api/v1/messaging/groups", "createGroup", "Messagerie", "Créer un groupe", "user_tenant", "messages.write",
       idem="optional", corps="CreateGroup", statut="201", donnees="Conversation", autres_statuts=["200"]),
    op("post", "/api/v1/messaging/conversations/{id}/members", "addGroupMember", "Messagerie", "Ajouter une organisation à un groupe", "user_tenant", "messages.write",
       chemin_params=[P_ID_10_60], corps="AddGroupMember", donnees="Conversation"),
    op("delete", "/api/v1/messaging/conversations/{id}/members/{orgId}", "removeGroupMember", "Messagerie", "Retirer une organisation d'un groupe", "user_tenant", "messages.write",
       chemin_params=[P_ID_10_60, ("orgId", chaine(1, 60))], donnees="Conversation"),
    op("post", "/api/v1/messaging/attachments/upload-url", "prepareAttachmentUpload", "Messagerie", "Préparer le dépôt d'une pièce jointe (photo, note vocale, document ; jamais de vidéo)",
       "user_tenant", "messages.write", corps="AttachmentUploadRequest", statut="201", donnees="UploadTarget"),
    op("post", "/api/v1/messaging/sync", "syncMessages", "Hors ligne", "Synchronisation différentielle des fils (lecture en POST)", "user_tenant", "messages.read",
       corps="DeltaSyncRequest", donnees="SyncResult"),
    op("get", "/api/v1/messaging/conversations/{id}/peers", "getConversationPeers", "Messagerie", "Participants d'une conversation", "user_tenant", "messages.read",
       chemin_params=[P_ID_10_60]),
    op("get", "/api/v1/messaging/conversations/{id}/messages", "listMessages", "Messagerie", "Lire un fil (pagination par curseur)", "user_tenant", "messages.read",
       chemin_params=[P_ID_10_60], requete=[("limit", entier(1, 100, default=30), False), ("before", INSTANT, False)], donnees="Message", liste=True),
    op("post", "/api/v1/messaging/conversations/{id}/messages", "postMessage", "Messagerie", "Envoyer un message (rejeu idempotent par localTempId)", "user_tenant", "messages.write",
       chemin_params=[P_ID_10_60], corps="PostMessage", statut="201", donnees="Message"),
    op("post", "/api/v1/messaging/conversations/{id}/archive", "archiveConversation", "Messagerie", "Archiver une conversation", "user_tenant", "messages.write",
       chemin_params=[P_ID_10_60], donnees="Conversation"),
    op("post", "/api/v1/messaging/conversations/{id}/block", "blockConversation", "Messagerie", "Bloquer une conversation (modération)", "user_tenant", "messages.moderate",
       chemin_params=[P_ID_10_60], corps="BlockConversation", donnees="Conversation"),
    # Appels audio
    op("get", "/api/v1/calls/config", "getCallConfig", "Appels audio", "Configuration des appels (audio seul)", "user_tenant", "calls.join", donnees="CallConfig"),
    op("get", "/api/v1/calls", "listCalls", "Appels audio", "Mes appels en cours", "user_tenant", "calls.join", donnees="CallSession", liste=True),
    op("get", "/api/v1/calls/eligible", "listEligibleInvitees", "Appels audio", "Personnes invitables dans une conversation", "user_tenant", "calls.start", requete=Q_CONV),
    op("post", "/api/v1/calls", "startCall", "Appels audio", "Lancer un appel audio (sonnerie)", "user_tenant", "calls.start", idem="optional",
       corps="StartCall", statut="201", donnees="CallSession"),
    op("get", "/api/v1/calls/history", "getCallHistory", "Appels audio", "Historique des appels d'une conversation", "user_tenant", "messages.read",
       requete=Q_CONV, donnees="CallSession", liste=True),
    op("get", "/api/v1/calls/{id}", "getCall", "Appels audio", "Lire un appel", "user_tenant", "calls.join", chemin_params=[P_ID_10_60], donnees="CallSession"),
    op("post", "/api/v1/calls/{id}/accept", "acceptCall", "Appels audio", "Accepter un appel", "user_tenant", "calls.join", chemin_params=[P_ID_10_60], donnees="CallSession"),
    op("post", "/api/v1/calls/{id}/decline", "declineCall", "Appels audio", "Refuser un appel", "user_tenant", "calls.join", chemin_params=[P_ID_10_60], donnees="CallSession"),
    op("post", "/api/v1/calls/{id}/cancel", "cancelCall", "Appels audio", "Annuler un appel sortant", "user_tenant", "calls.join", chemin_params=[P_ID_10_60], donnees="CallSession"),
    op("post", "/api/v1/calls/{id}/leave", "leaveCall", "Appels audio", "Quitter un appel", "user_tenant", "calls.join", chemin_params=[P_ID_10_60], donnees="CallSession"),
    op("post", "/api/v1/calls/{id}/end", "endCall", "Appels audio", "Terminer un appel", "user_tenant", "calls.join", chemin_params=[P_ID_10_60], donnees="CallSession"),
    op("post", "/api/v1/calls/{id}/token", "issueCallToken", "Appels audio", "Délivrer un jeton LiveKit AUDIO SEUL", "user_tenant", "calls.join",
       chemin_params=[P_ID_10_60], donnees="CallToken"),
    # Statuts 24 h
    op("get", "/api/v1/statuses", "listStatuses", "Statuts 24 h", "Fil des statuts non expirés de mes contacts", "user_tenant", "messages.read", donnees="Status", liste=True),
    op("post", "/api/v1/statuses/media/upload-url", "prepareStatusMediaUpload", "Statuts 24 h", "Préparer le dépôt d'un média de statut (image ou audio)", "user_tenant", "messages.write",
       corps="MediaUploadRequest", statut="201", donnees="UploadTarget"),
    op("post", "/api/v1/statuses", "publishStatus", "Statuts 24 h", "Publier un statut (expire à + 24 h)", "user_tenant", "messages.write", idem="optional",
       corps="PublishStatus", statut="201", donnees="Status", autres_statuts=["200"]),
    op("post", "/api/v1/statuses/{id}/view", "markStatusViewed", "Statuts 24 h", "Marquer un statut comme vu (idempotent)", "user_tenant", "messages.read", chemin_params=[P_ID_UUID]),
    op("get", "/api/v1/statuses/{id}/viewers", "listStatusViewers", "Statuts 24 h", "Spectateurs de mon statut", "user_tenant", "messages.write", chemin_params=[P_ID_UUID]),
    op("delete", "/api/v1/statuses/{id}", "deleteStatus", "Statuts 24 h", "Supprimer mon statut", "user_tenant", "messages.write", chemin_params=[P_ID_UUID]),
    # Profil de communication
    op("get", "/api/v1/comm-profile", "getCommProfile", "Profil de communication", "Lire mon profil de communication", "user_tenant", donnees="CommProfile"),
    op("put", "/api/v1/comm-profile", "updateCommProfile", "Profil de communication", "Modifier mon profil (nom, avatar, humeur, confidentialité, heures silencieuses)", "user_tenant",
       corps="CommProfileUpdate", donnees="CommProfile"),
    op("post", "/api/v1/comm-profile/avatar/upload-url", "prepareAvatarUpload", "Profil de communication", "Préparer le dépôt de mon avatar", "user_tenant",
       corps="MediaUploadRequest", statut="201", donnees="UploadTarget"),
    # SMS
    op("get", "/api/v1/sms/consent", "listSmsConsents", "SMS", "Lire mes consentements SMS", "user_tenant", "sms.consent"),
    op("post", "/api/v1/sms/consent", "grantSmsConsent", "SMS", "Donner mon consentement SMS (opt-in explicite)", "user_tenant", "sms.consent",
       corps="SmsConsentRequest", statut="201", donnees="SmsConsent"),
    op("delete", "/api/v1/sms/consent", "withdrawSmsConsent", "SMS", "Retirer mon consentement SMS", "user_tenant", "sms.consent",
       corps="SmsConsentRequest", donnees="SmsConsent"),
    op("get", "/api/v1/sms/settings", "getSmsSettings", "SMS", "Réglages SMS publics (expéditeur, heures silencieuses, plafonds)", "user_tenant"),
    op("get", "/api/v1/sms/messages", "listSmsMessages", "SMS", "Journal des SMS de l'organisation", "user_tenant", "sms.read",
       requete=[("userId", chaine(1, 60), False), ("status", STATUT_SMS, False), ("batchId", chaine(1, 60), False),
                ("limit", entier(1, 200), False), ("page", entier(1), False)], donnees="SmsMessage", liste=True),
    op("get", "/api/v1/sms/messages/{id}", "getSmsMessage", "SMS", "Lire un SMS et son statut de remise", "user_tenant", "sms.read",
       chemin_params=[P_ID_10_60], donnees="SmsMessage"),
    op("get", "/api/v1/sms/batches", "listSmsBatches", "SMS", "Bilans des envois groupés", "user_tenant", "sms.read"),
    op("post", "/api/v1/sms/test-send", "testSendSms", "SMS", "Envoi SMS de test (garde-fous appliqués)", "user_tenant", "sms.send",
       corps="SmsTestSend", statut="201", donnees="SmsTestSendResult", autres_statuts=["422"]),
    # Webhooks fournisseurs
    op("post", "/api/v1/webhooks/twilio/status", "receiveTwilioStatus", "Webhooks", "Rappel de statut de remise Twilio (signé)", "twilio",
       corps="TwilioStatusCallback", donnees="WebhookAck"),
    op("post", "/api/v1/webhooks/livekit", "receiveLiveKitEvent", "Webhooks", "Événement LiveKit (fin de salle, participants) signé", "livekit",
       corps="LiveKitWebhookEvent", donnees="WebhookAck"),
    # Intégration inter-blocs V1..V10
    op("post", "/api/v1/integration/conversations", "integrationOpenConversation", "Intégration V1-V10", "Ouvrir (ou retrouver) la conversation d'un sujet métier", "service:conversations",
       idem="required", corps="IntegrationConversationRequest", statut="201", donnees="IntegrationConversationResult", autres_statuts=["200"]),
    op("post", "/api/v1/integration/notifications", "integrationNotify", "Intégration V1-V10", "Notifier N personnes (in-app, push, SMS)", "service:notifications",
       idem="required", corps="IntegrationNotificationRequest", statut="201", donnees="IntegrationNotificationResult"),
    op("post", "/api/v1/integration/sms", "integrationSendSms", "Intégration V1-V10", "Acheminer un SMS (alerte ou vérification du téléphone)", "service:sms",
       idem="required", corps="IntegrationSmsRequest", statut="202", donnees="IntegrationSmsResult"),
    op("post", "/api/v1/integration/directory", "integrationSyncDirectory", "Intégration V1-V10", "Projeter l'annuaire V1 (portée réservée à V1)", "service:directory",
       idem="required", corps="IntegrationDirectoryRequest", donnees="IntegrationDirectoryResult"),
]

PORTEES = {
    "comm.integration.conversations": "Ouvrir des conversations de sujet métier (V1..V10).",
    "comm.integration.notifications": "Notifier des personnes (V1..V10).",
    "comm.integration.sms": "Acheminer des SMS (V1..V10).",
    "comm.integration.directory": "Projeter l'annuaire de communication (V1 uniquement).",
}


def construire_operation(o):
    """Construit l'objet Operation OpenAPI d'une entrée de la table."""
    params = [{"$ref": "#/components/parameters/CorrelationHeader"}]
    if o["auth"] == "user_tenant":
        params.append({"$ref": "#/components/parameters/OrganizationId"})
    if o["idem"] == "optional":
        params.append({"$ref": "#/components/parameters/IdempotencyKeyOptional"})
    elif o["idem"] == "required":
        params.append({"$ref": "#/components/parameters/IdempotencyKeyRequired"})
    for nom, schema in o["chemin_params"]:
        params.append({"name": nom, "in": "path", "required": True, "schema": schema})
    for nom, schema, requis in o["requete"]:
        params.append({"name": nom, "in": "query", "required": requis, "schema": schema})

    if o["auth"] == "public":
        securite = []
    elif o["auth"] in ("user", "user_tenant"):
        securite = [{"v1UserJwt": []}]
    elif o["auth"].startswith("service:"):
        securite = [{"oauth2": [f"comm.integration.{o['auth'].split(':', 1)[1]}"]}]
    elif o["auth"] == "twilio":
        securite = [{"twilioSignature": []}]
    else:
        securite = [{"livekitWebhook": []}]

    if o["donnees"]:
        donnees = {"type": "array", "items": ref(o["donnees"])} if o["liste"] else ref(o["donnees"])
    else:
        donnees = {"type": "object"}
    schema_succes = {"allOf": [ref("SuccessEnvelope"), {"type": "object", "properties": {"data": donnees}}]}
    reponses = {o["statut"]: {"description": "Succès (enveloppe CDC A.5).", "content": {"application/json": {"schema": schema_succes}}}}
    for s in o["autres_statuts"]:
        if s == "422":
            continue
        reponses[s] = {"description": "Rejeu idempotent : ressource existante renvoyée.", "content": {"application/json": {"schema": schema_succes}}}
    codes = ["400", "401", "403", "404", "409", "422", "429", "503"]
    if o["auth"] == "public":
        codes = ["503"]
    if o["corps"]:
        codes.append("413")
    for c in sorted(set(codes)):
        reponses[c] = {"$ref": f"#/components/responses/{ERREURS[c][0]}"}

    descr = o["description"] or o["resume"] + "."
    if o["permission"]:
        descr += f" Permission requise : `{o['permission']}`."
    if o["auth"] == "user_tenant":
        descr += " Isolation : ressource d'une autre organisation = 404."
    if o["auth"].startswith("service:"):
        descr += " Jeton de service Keycloak (client credentials) porteur de la portée et des revendications `agk_bloc` / `agk_version` (V1..V10). Un jeton de service n'ouvre aucune route utilisateur."

    sortie = {
        "operationId": o["operation_id"],
        "summary": o["resume"],
        "description": descr,
        "tags": [o["tag"]],
        "security": securite,
        "parameters": params,
    }
    if o["corps"]:
        contenu = {"application/json": {"schema": ref(o["corps"])}}
        if o["auth"] == "twilio":
            contenu["application/x-www-form-urlencoded"] = {"schema": ref(o["corps"])}
        if o["auth"] == "livekit":
            contenu = {"application/webhook+json": {"schema": ref(o["corps"])}}
        sortie["requestBody"] = {"required": True, "content": contenu}
    sortie["responses"] = reponses
    sortie["x-status"] = STATUT
    sortie["x-lot"] = "COMP-05 — CORE-COM-01"
    if o["permission"]:
        sortie["x-permission"] = o["permission"]
    sortie["x-idempotency"] = {"none": "aucune", "optional": "Idempotency-Key facultative", "required": "Idempotency-Key obligatoire"}[o["idem"]]
    return sortie


def construire_openapi():
    chemins = {}
    for o in OPERATIONS:
        chemins.setdefault(o["chemin"], {})[o["methode"]] = construire_operation(o)
    tags = []
    for o in OPERATIONS:
        if o["tag"] not in [t["name"] for t in tags]:
            tags.append({"name": o["tag"]})
    return {
        "openapi": "3.1.0",
        "jsonSchemaDialect": "https://json-schema.org/draft/2020-12/schema",
        "info": {
            "title": "AGRIKONNECT CORE-MESH — CORE-COM-01 (COMP-05) Communication API (addendum CORE-API-CONTRACTS-ADD-COM-01)",
            "version": "0.1.0-proposal",
            "description": (
                "Push, appels audio seuls, messagerie et pièces jointes, statuts 24 h, profil de communication, SMS, "
                "synchronisation hors ligne et intégration inter-blocs V1..V10, implantés NATIVEMENT dans CORE-COM-01 (COMP-05) "
                "(aucune passerelle vers un service externe).\n\n"
                "Statut PROPOSED : aucun endpoint n'est implémenté ni déployé. Le temps réel (/realtime) est décrit dans "
                "`x-realtime` (WebSocket, hors périmètre OpenAPI)."
            ),
            "x-status": STATUT,
            "x-gate": "Revue architecte de l'addendum puis ouverture du Lot 8",
            "x-service-code": "CORE-COM-01",
            "x-component": "COMP-05",
            "x-logical-database": "core_communication",
            "x-physical-database": "AGRIKONNECT_DB_02",
            "x-identity": "Identité humaine en V1 (Supabase Auth) : JWT V1 validé par IdentityContextPort, cache par empreinte SHA-256, 503 IDENTITY_UNAVAILABLE en panne. Aucune authentification parallèle.",
            "x-sensitive-data-policy": "Aucun secret en clair. Jetons Push en écriture seule ; numéros masqués en lecture ; secrets LiveKit/Twilio/FCM/APNs/stockage lus dans Vault KV v2.",
            "x-supersedes": "CORE-COM-CONTRACT-PROPOSAL-001 (surface d'intégration reprise et réconciliée, § 4 de l'addendum).",
        },
        "servers": [{"url": "/", "description": "Serveur relatif ; routage APISIX vers CORE-COM-01."}],
        "security": [{"v1UserJwt": []}],
        "tags": tags,
        "paths": chemins,
        "components": {
            "securitySchemes": {
                "v1UserJwt": {"type": "http", "scheme": "bearer", "bearerFormat": "JWT",
                              "description": "Jeton d'accès V1 (Supabase Auth) relayé tel quel ; validé par IdentityContextPort (signature, expiration, révocation)."},
                "oauth2": {"type": "oauth2", "description": "Jeton de service Keycloak (client credentials), court, porteur de agk_bloc et agk_version.",
                           "flows": {"clientCredentials": {"tokenUrl": "https://keycloak.agrikonnect.invalid/realms/agrikonnect/protocol/openid-connect/token",
                                                           "scopes": PORTEES}}},
                "twilioSignature": {"type": "apiKey", "in": "header", "name": "X-Twilio-Signature",
                                    "description": "Signature HMAC-SHA1 Twilio vérifiée avec le jeton d'authentification lu dans Vault."},
                "livekitWebhook": {"type": "apiKey", "in": "header", "name": "Authorization",
                                   "description": "JWT signé par LiveKit (clé et secret API lus dans Vault)."},
            },
            "parameters": PARAMETRES,
            "responses": REPONSES,
            "schemas": SCHEMAS,
        },
        "x-status": STATUT,
        "x-realtime": {
            "transport": "WebSocket (Socket.IO) — passerelle NestJS @WebSocketGateway({ namespace: '/realtime' })",
            "adapter": "Redis (Pub/Sub ou Streams, selon ARB-2) pour le multi-instance",
            "handshake": "Même garde d'identité que HTTP (JWT V1) ; revalidation aux actions sensibles ; déconnexion sur identity.session_revoked",
            "rooms": ["user:<userId>", "org:<organizationId>"],
            "serverEvents": ["notification:new", "conversation:new", "conversation:blocked", "message:new", "message:read",
                             "call:incoming", "status:published", "status:viewed", "presence:last_seen"],
            "sendGuard": "Aucune écriture en base depuis le socket : toute écriture passe par l'API REST validée (sendGuard).",
        },
        "x-events-consumed": ["identity.session_revoked", "identity.access_changed", "membership.roles_changed"],
    }


# ---------------------------------------------------------------------------
# Événements comm.*.v1 (enveloppe canonique CORE-EVT, payload sans donnée personnelle)
# ---------------------------------------------------------------------------
PAYLOADS = {
    "CommConversationOpened": objet({
        "conversationId": UUIDV7,
        "subjectType": chaine(motif=r"^(DIRECT|GROUP|V(10|[1-9])\.[A-Z][A-Z0-9_]{1,39})$"),
        "subjectId": chaine(1, 128),
        "participantOrgIds": tableau(chaine(1, 128), maxi=30, uniqueItems=True),
        "openedVia": {"type": "string", "enum": ["USER", "INTEGRATION"]},
        "requestedBy": chaine(1, 64, description="Code du bloc/version demandeur (V1..V10) ou USER."),
    }, ["conversationId", "subjectType", "participantOrgIds", "openedVia"], title="Conversation ouverte"),
    "CommMessageSent": objet({
        "conversationId": UUIDV7, "messageId": UUIDV7,
        "senderOrganizationId": nullable(chaine(1, 128)),
        "attachmentCount": entier(0, 5), "viaOfflineSync": {"type": "boolean"},
    }, ["conversationId", "messageId", "attachmentCount", "viaOfflineSync"], title="Message accepté"),
    "CommCallStarted": objet({
        "callId": UUIDV7, "conversationId": UUIDV7, "kind": {"type": "string", "enum": ["DIRECT", "GROUP"]},
        "media": {"const": "AUDIO"}, "inviteeCount": entier(1, 49),
    }, ["callId", "conversationId", "kind", "media", "inviteeCount"], title="Appel audio lancé"),
    "CommCallEnded": objet({
        "callId": UUIDV7, "conversationId": UUIDV7,
        "status": {"type": "string", "enum": ["ENDED", "DECLINED", "CANCELLED", "MISSED", "FAILED"]},
        "reason": nullable(chaine(maxi=80)), "durationSeconds": nullable(entier(0)),
    }, ["callId", "conversationId", "status"], title="Appel terminé"),
    "CommNotificationRequested": objet({
        "notificationRequestId": UUIDV7, "notificationType": chaine(1, 80),
        "recipientCount": entier(1, 1000),
        "channels": tableau(CANAL_COMM, 1, 3, uniqueItems=True),
        "requestedBy": chaine(1, 64),
    }, ["notificationRequestId", "notificationType", "recipientCount", "channels", "requestedBy"], title="Notification demandée"),
    "CommStatusPublished": objet({
        "statusId": UUIDV7, "authorOrganizationId": nullable(chaine(1, 128)),
        "kind": {"type": "string", "enum": ["TEXT", "IMAGE", "AUDIO"]},
        "privacy": {"type": "string", "enum": ["ALL_CONTACTS", "SELECTED"]},
        "selectedAudienceCount": entier(0, 256), "expiresAt": INSTANT, "viaOfflineSync": {"type": "boolean"},
    }, ["statusId", "kind", "privacy", "expiresAt", "viaOfflineSync"], title="Statut publié"),
    "CommPushDispatched": objet({
        "dispatchId": UUIDV7, "recipientId": UUID, "notificationType": chaine(1, 80),
        "genre": {"type": "string", "enum": ["NOTIFICATION", "APPEL_ENTRANT", "APPEL_TERMINE"]},
        "devicesTargeted": entier(0), "sent": entier(0), "failed": entier(0), "revoked": entier(0), "skipped": entier(0),
        "quietHours": {"type": "boolean"},
    }, ["dispatchId", "recipientId", "notificationType", "genre", "devicesTargeted", "sent", "failed"], title="Envoi Push traité"),
}

EVENEMENTS = [
    # type, titre, payload, partition, idempotence, stream, exemple
    ("comm.conversation.opened.v1", "Conversation ouverte", "CommConversationOpened", "payload.conversationId", "conversationId + OPENED", "core-mesh.comm.conversation.v1",
     {"conversationId": "019a3c4e-1b2c-7d3e-8f40-000000000101", "subjectType": "V2.ORDER", "subjectId": "CMD-2026-0042",
      "participantOrgIds": ["org-coop-kinshasa", "org-acheteur-01"], "openedVia": "INTEGRATION", "requestedBy": "V2"}),
    ("comm.message.sent.v1", "Message accepté", "CommMessageSent", "payload.conversationId", "messageId + SENT", "core-mesh.comm.message.v1",
     {"conversationId": "019a3c4e-1b2c-7d3e-8f40-000000000101", "messageId": "019a3c4e-1b2c-7d3e-8f40-000000000102",
      "senderOrganizationId": None, "attachmentCount": 1, "viaOfflineSync": True}),
    ("comm.call.started.v1", "Appel audio lancé", "CommCallStarted", "payload.callId", "callId + STARTED", "core-mesh.comm.call.v1",
     {"callId": "019a3c4e-1b2c-7d3e-8f40-000000000103", "conversationId": "019a3c4e-1b2c-7d3e-8f40-000000000101",
      "kind": "DIRECT", "media": "AUDIO", "inviteeCount": 1}),
    ("comm.call.ended.v1", "Appel terminé", "CommCallEnded", "payload.callId", "callId + ENDED", "core-mesh.comm.call.v1",
     {"callId": "019a3c4e-1b2c-7d3e-8f40-000000000103", "conversationId": "019a3c4e-1b2c-7d3e-8f40-000000000101",
      "status": "ENDED", "reason": "room_finished", "durationSeconds": 184}),
    ("comm.notification.requested.v1", "Notification demandée", "CommNotificationRequested", "payload.notificationRequestId",
     "notificationRequestId + REQUESTED", "core-mesh.comm.notification.v1",
     {"notificationRequestId": "019a3c4e-1b2c-7d3e-8f40-000000000104", "notificationType": "order.confirmed",
      "recipientCount": 3, "channels": ["IN_APP", "PUSH"], "requestedBy": "V2"}),
    ("comm.status.published.v1", "Statut publié", "CommStatusPublished", "payload.statusId", "statusId + PUBLISHED", "core-mesh.comm.status.v1",
     {"statusId": "019a3c4e-1b2c-7d3e-8f40-000000000105", "authorOrganizationId": "org-coop-kinshasa", "kind": "IMAGE",
      "privacy": "ALL_CONTACTS", "selectedAudienceCount": 0, "expiresAt": "2026-12-11T12:00:00Z", "viaOfflineSync": False}),
    ("comm.push.dispatched.v1", "Envoi Push traité", "CommPushDispatched", "payload.recipientId", "dispatchId + DISPATCHED", "core-mesh.comm.push.v1",
     {"dispatchId": "019a3c4e-1b2c-7d3e-8f40-000000000106", "recipientId": "7f1e2d3c-4b5a-4987-8a6b-5c4d3e2f1a0b",
      "notificationType": "message.received", "genre": "NOTIFICATION", "devicesTargeted": 2, "sent": 2, "failed": 0,
      "revoked": 0, "skipped": 0, "quietHours": False}),
]


def construire_evenements():
    """Écrit catalogue, schémas, exemples et cas négatifs des 7 événements comm.*."""
    (EVT_DIR / "schemas" / "events").mkdir(parents=True, exist_ok=True)
    (EVT_DIR / "examples").mkdir(parents=True, exist_ok=True)
    (EVT_DIR / "tests").mkdir(parents=True, exist_ok=True)

    payloads_schema = {
        "$schema": "https://json-schema.org/draft/2020-12/schema",
        "$id": f"{BASE_ID}/payloads-com.schema.json",
        "title": "AGRIKONNECT CORE-MESH — Payloads des événements de communication (addendum ADD-COM-01)",
        "description": "PROPOSITION. Identifiants pseudonymes uniquement : jamais de nom, téléphone, e-mail, texte, légende, média ni jeton.",
        "$defs": PAYLOADS,
        "x-status": STATUT,
    }
    ecrire_json(EVT_DIR / "schemas" / "payloads-com.schema.json", payloads_schema)

    # Schéma de catalogue DÉRIVÉ du canonique (lu, non modifié) : seules la
    # référence et la liste fermée des payloads changent.
    canon = json.loads((CANON_EVT / "schemas" / "event-catalog.schema.json").read_text(encoding="utf-8"))
    derive = deepcopy(canon)
    derive["$id"] = f"{BASE_ID}/event-catalog-add-com-01.schema.json"
    derive["title"] = "Schéma du catalogue d'événements — addendum CORE-EVENT-CONTRACTS-ADD-COM-01"
    derive["properties"]["reference"] = {"const": "CORE-EVENT-CONTRACTS-ADD-COM-01"}
    derive["properties"]["events"]["items"]["properties"]["payloadDefinition"]["enum"] = sorted(PAYLOADS)
    derive["properties"]["events"]["items"]["properties"]["externalConsumers"] = {"type": "array", "items": {"type": "string", "pattern": "^V(10|[1-9])$"}, "uniqueItems": True}
    derive["properties"]["extends"] = {"const": "CORE-EVENT-CONTRACTS-001"}
    # COMP-NUMEROTATION-001 : CORE-COM-01 (COMP-05) devient un service CORE-MESH
    # à part entière. Le canonique (scellé, non modifié) ne le connaît pas : il
    # est ajouté ici aux listes fermées de producteurs et de consommateurs.
    proprietes = derive["properties"]["events"]["items"]["properties"]
    for cle in ("producer",):
        enum = proprietes[cle]["enum"]
        if "CORE-COM-01" not in enum:
            enum.insert(enum.index("CORE-INT-01"), "CORE-COM-01")
    enum_conso = proprietes["consumers"]["items"]["enum"]
    if "CORE-COM-01" not in enum_conso:
        enum_conso.insert(enum_conso.index("CORE-INT-01"), "CORE-COM-01")
    ecrire_json(EVT_DIR / "schemas" / "event-catalog-add-com-01.schema.json", derive)

    evenements = []
    negatifs = []
    for i, (type_, titre, defn, partition, idem, flux, exemple) in enumerate(EVENEMENTS, start=1):
        schema = {
            "$schema": "https://json-schema.org/draft/2020-12/schema",
            "$id": f"{BASE_ID}/{type_}/1.0.0",
            "title": titre,
            "description": f"{titre} — contrat proposé (addendum ADD-COM-01).",
            "allOf": [
                {"$ref": f"{BASE_ID}/envelope.schema.json"},
                {"type": "object", "properties": {"eventType": {"const": type_}, "eventVersion": {"const": 1}, "schemaVersion": {"const": "1.0.0"},
                                                  "producerService": {"const": "CORE-COM-01"}, "dataClassification": {"const": "interne"}},
                 "required": ["eventType", "eventVersion", "schemaVersion", "payload"]},
                {"properties": {"payload": {"$ref": f"{BASE_ID}/payloads-com.schema.json#/$defs/{defn}"}}},
            ],
            "x-status": STATUT, "x-compatibility": "BACKWARD", "x-producer": "CORE-COM-01", "x-consumers": ["CORE-OBS-01"],
            "x-external-consumers": [f"V{n}" for n in range(1, 11)],
            "x-partition-key": partition, "x-idempotency-key": idem, "x-data-classification": "interne",
            "x-stream": flux, "x-payload-definition": defn,
            "x-retry-thresholds": "TBD (RES-12)", "x-max-payload-size": "TBD (RES-16)",
            "x-personal-data": "aucune (identifiants pseudonymes seulement)",
        }
        ecrire_json(EVT_DIR / "schemas" / "events" / f"{type_}.schema.json", schema)

        champ_partition = partition.split(".", 1)[1]
        champ_idem = idem.split(" + ")[0]
        suffixe = idem.split(" + ")[1]
        evenement_id = f"019a3c4e-1b2c-7d3e-8f40-0000000002{i:02d}"
        doc = {
            "eventId": evenement_id, "eventType": type_, "eventVersion": 1, "schemaVersion": "1.0.0",
            "occurredAt": "2026-12-10T12:00:00Z", "emittedAt": "2026-12-10T12:00:01Z",
            "producerService": "CORE-COM-01", "producerInstance": "core-com-01-a",
            "correlationId": f"019a3c4e-1b2c-7d3e-8f40-0000000003{i:02d}", "causationId": None,
            "idempotencyKey": f"{exemple[champ_idem]}:{suffixe}", "partitionKey": str(exemple[champ_partition]),
            "dataClassification": "interne", "payload": exemple,
        }
        ecrire_json(EVT_DIR / "examples" / f"{type_}.json", doc)
        evenements.append({
            "eventType": type_, "title": titre, "description": schema["description"], "producer": "CORE-COM-01",
            "consumers": ["CORE-OBS-01"], "externalConsumers": [f"V{n}" for n in range(1, 11)],
            "partitionKey": partition, "idempotencyKey": idem, "dataClassification": "interne",
            "payloadDefinition": defn, "stream": flux, "compatibility": "BACKWARD", "status": STATUT,
            "schema": f"schemas/events/{type_}.schema.json", "example": f"examples/{type_}.json",
        })

        # Cas négatifs : chacun DOIT être rejeté par le schéma de l'événement.
        cible = f"schemas/events/{type_}.schema.json"
        def neg(suffixe_id, description, mutation):
            d = deepcopy(doc)
            mutation(d)
            negatifs.append({"id": f"NEG-COM-{len(negatifs) + 1:03d}", "event": type_, "description": description,
                             "targetSchema": cible, "document": d})
        neg("tenant", "tenantId interdit dans l'enveloppe", lambda d: d.__setitem__("tenantId", "org-1"))
        neg("pii", "donnée personnelle (téléphone) interdite dans le payload", lambda d: d["payload"].__setitem__("phone", "+243810000000"))
        neg("producer", "producteur autre que CORE-COM-01 refusé", lambda d: d.__setitem__("producerService", "CORE-OBS-01"))
        neg("payload", "payload absent refusé", lambda d: d.pop("payload"))
        if type_ == "comm.call.started.v1":
            neg("video", "appel vidéo refusé (audio seul)", lambda d: d["payload"].__setitem__("media", "VIDEO"))
        if type_ == "comm.message.sent.v1":
            neg("texte", "texte du message interdit dans l'événement", lambda d: d["payload"].__setitem__("body", "bonjour"))
        if type_ == "comm.status.published.v1":
            neg("legende", "légende du statut interdite dans l'événement", lambda d: d["payload"].__setitem__("caption", "récolte"))

    catalogue = {
        "reference": "CORE-EVENT-CONTRACTS-ADD-COM-01", "extends": "CORE-EVENT-CONTRACTS-001",
        "version": "0.1.0-proposal", "status": STATUT, "compatibility": "BACKWARD",
        "envelope": "../../CORE-EVENT-CONTRACTS-001/schemas/envelope.schema.json",
        "payloads": "schemas/payloads-com.schema.json",
        "transport": {"reference": "CORE-EVENT-TRANSPORT-001", "outbox": "core_communication.comm_outbox_events",
                      "relay": "CORE-EVT-02 (Lot 5)", "broker": "Redis Streams — phase 1 (RES-01)",
                      "deliveryGuarantee": "at-least-once", "exactlyOnceEndToEnd": False},
        "events": evenements,
    }
    ecrire_json(EVT_DIR / "event-catalog.json", catalogue)
    ecrire_json(EVT_DIR / "tests" / "negative-cases.json",
                {"reference": "CORE-EVENT-CONTRACTS-ADD-COM-01", "status": STATUT, "cases": negatifs})


def ecrire_json(chemin, donnees):
    chemin.parent.mkdir(parents=True, exist_ok=True)
    chemin.write_text(json.dumps(donnees, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n")


def main():
    (API_DIR / "openapi").mkdir(parents=True, exist_ok=True)
    texte = yaml.safe_dump(construire_openapi(), allow_unicode=True, sort_keys=False, width=120)
    (API_DIR / "openapi" / "core-com-01.openapi.yaml").write_text(texte, encoding="utf-8", newline="\n")
    construire_evenements()
    print(f"OpenAPI : {len({o['chemin'] for o in OPERATIONS})} chemins, {len(OPERATIONS)} opérations ; événements : {len(EVENEMENTS)}")


if __name__ == "__main__":
    main()

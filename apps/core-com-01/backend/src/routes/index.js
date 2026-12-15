import { Router } from "express";

import sessionRoutes from "../modules/session/session.routes.js";
import notificationsRoutes from "../modules/notifications/notifications.routes.js";
import messagingRoutes from "../modules/messaging/messaging.routes.js";
import callsRoutes from "../modules/calls/calls.routes.js";
import livekitWebhookRoutes from "../modules/calls/calls.webhook.js";
import pushDevicesRoutes from "../modules/push/push.routes.js";
import smsDeliveryRoutes, { twilioWebhookRouter } from "../modules/smsDelivery/smsDelivery.routes.js";
import integrationRoutes from "../modules/integration/integration.routes.js";
import statusRoutes from "../modules/status/status.routes.js";
import commProfileRoutes from "../modules/commProfile/commProfile.routes.js";
import { requireVerifiedForWrites } from "../middleware/auth.js";

/**
 * Routes de l'application autonome « message-appel-ofline, push ».
 *
 * Périmètre STRICT : Push, Appels audio, Messagerie & Notifications & SMS,
 * Synchronisation Offline. Aucune route des anciens modules métier V1 ni
 * d'authentification (connexion, inscription) n'est montée ici.
 */
const router = Router();

/**
 * POST qui ne sont que des lectures (aucun contenu publié) : la garde « compte
 * vérifié » ne s'y applique pas — synchronisation Offline et vue d'un statut.
 */
export const estLectureEnPost = (baseUrl = "", path = "") => {
  const chemin = path.replace(/\/$/, "");
  if (baseUrl.endsWith("/messaging")) return chemin === "/sync";
  if (baseUrl.endsWith("/statuses")) return /^\/[0-9a-f-]{36}\/view$/i.test(chemin);
  return false;
};

const gardeCommunication = (req, res, next) =>
  estLectureEnPost(req.baseUrl, req.path) ? next() : requireVerifiedForWrites(req, res, next);

router.get("/health", (_req, res) => {
  res.json({
    success: true,
    data: {
      status: "ok",
      module: "core-mesh-comm-offline-push",
      version: "1.0.0",
      uptime: Math.round(process.uptime()),
      timestamp: new Date().toISOString(),
    },
  });
});

// Push (appareils), puis contexte de l'utilisateur courant (lecture seule).
router.use("/comm/me/push-devices", pushDevicesRoutes);
router.use("/comm/me", sessionRoutes);

// Notifications, Messages, Appels & Synchronisation Offline
router.use("/notifications", notificationsRoutes);
router.use(["/messaging", "/calls", "/statuses", "/comm-profile"], gardeCommunication);
router.use("/messaging", messagingRoutes);
router.use("/calls", callsRoutes);
// Statuts éphémères 24 h et profil de COMMUNICATION (≠ profil métier V1).
router.use("/statuses", statusRoutes);
router.use("/comm-profile", commProfileRoutes);

// SMS : consentement, suivi de remise (authentifiés) ; accusés Twilio (signés).
router.use("/sms", smsDeliveryRoutes);
router.use("/webhooks/twilio", twilioWebhookRouter);
router.use("/webhooks/livekit", livekitWebhookRoutes);
// Contrat service-à-service V1→V10 (jetons de service, jamais de route utilisateur).
router.use("/integration", integrationRoutes);

export default router;

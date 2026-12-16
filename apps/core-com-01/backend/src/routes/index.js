import { Router } from "express";

import sessionRoutes from "../modules/session/session.routes.js";
import notificationsRoutes from "../modules/notifications/notifications.routes.js";
import messagingRoutes from "../modules/messaging/messaging.routes.js";
import callsRoutes from "../modules/calls/calls.routes.js";
import livekitWebhookRoutes from "../modules/calls/calls.webhook.js";
import pushDevicesRoutes from "../modules/push/push.routes.js";
import integrationRoutes from "../modules/integration/integration.routes.js";
import commProfileRoutes from "../modules/commProfile/commProfile.routes.js";
import { requireVerifiedForWrites } from "../middleware/auth.js";

/**
 * Routes de l'application autonome « message-appel-ofline, push ».
 *
 * Périmètre STRICT (décision du fondateur, 2026-12-16) : Push, Appels audio
 * (zéro vidéo), Messagerie & Notifications (in-app, push), Synchronisation
 * Offline. Les statuts éphémères et le SMS sortant ne font plus partie de
 * COMP-05 : le SMS relève de COMP-06 / CORE-INT-01. Aucune route des anciens
 * modules métier V1 ni d'authentification n'est montée ici.
 */
const router = Router();

/**
 * POST qui ne sont que des lectures (aucun contenu publié) : la garde « compte
 * vérifié » ne s'y applique pas — synchronisation Offline.
 */
export const estLectureEnPost = (baseUrl = "", path = "") => {
  const chemin = path.replace(/\/$/, "");
  if (baseUrl.endsWith("/messaging")) return chemin === "/sync";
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
router.use(["/messaging", "/calls", "/comm-profile"], gardeCommunication);
router.use("/messaging", messagingRoutes);
router.use("/calls", callsRoutes);
// Profil de COMMUNICATION (≠ profil métier V1).
router.use("/comm-profile", commProfileRoutes);

// Accusés LiveKit (signés).
router.use("/webhooks/livekit", livekitWebhookRoutes);
// Contrat service-à-service V1→V10 (jetons de service, jamais de route utilisateur).
router.use("/integration", integrationRoutes);

export default router;

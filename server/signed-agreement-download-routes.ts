import type { Express } from "express";
import { TRPCError } from "@trpc/server";
import {
  assertAgreementReader,
  assertAgreementArtifactAccess,
  readAgreementArtifact,
  readFrozenTermsArtifact,
} from "./signed-agreements";

function errorStatus(error: unknown) {
  if (error instanceof TRPCError) {
    if (error.code === "NOT_FOUND") return 404;
    if (["UNAUTHORIZED", "FORBIDDEN"].includes(error.code)) return 403;
    if (error.code === "BAD_REQUEST") return 400;
  }
  return 503;
}
function attachment(name: string) {
  const safe = name.replace(/[\r\n\x00-\x1f]/g, "").slice(0, 180);
  const ascii = safe.replace(/[^\x20-\x7e]|[\\";]/g, "-");
  return `attachment; filename="${ascii || "signed-agreement.pdf"}"; filename*=UTF-8''${encodeURIComponent(safe).replace(/['()*]/g, c => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}`;
}
export function registerSignedAgreementDownloadRoutes(app: Express) {
  app.get("/api/signed-agreements/:id/:kind", async (req, res) => {
    res.set({
      "Cache-Control": "private, no-store, max-age=0",
      "X-Content-Type-Options": "nosniff",
    });
    try {
      if (!["signed", "certificate", "original"].includes(req.params.kind)) {
        res.status(404).end();
        return;
      }
      const reader = await assertAgreementReader(req);
      const kind = req.params.kind as "signed" | "certificate" | "original";
      const document = await readAgreementArtifact(req.params.id, kind, reader);
      const fresh = await assertAgreementReader(req, reader);
      if (fresh.role !== reader.role) {
        res.status(403).end();
        return;
      }
      const current = await assertAgreementArtifactAccess(req.params.id, fresh);
      if (current.integrityMac !== document.integrityMac) {
        res.status(409).end();
        return;
      }
      // Recheck metadata and ownership without regenerating or rereading artifact bytes.
      res.set({
        "Content-Type": "application/pdf",
        "Content-Disposition": attachment(document.name),
      });
      res.status(200).send(document.bytes);
    } catch (error) {
      if (!res.headersSent)
        res
          .status(errorStatus(error))
          .json({
            error:
              "The saved agreement could not be downloaded. Please refresh or contact JLT.",
          });
    }
  });
  app.get("/api/agreement-versions/terms/:id/original", async (req, res) => {
    res.set({
      "Cache-Control": "private, no-store, max-age=0",
      "X-Content-Type-Options": "nosniff",
    });
    try {
      if (
        !/^[1-9]\d*$/.test(req.params.id) ||
        !Number.isSafeInteger(Number(req.params.id))
      ) {
        res.status(404).end();
        return;
      }
      const reader = await assertAgreementReader(req);
      const document = await readFrozenTermsArtifact(Number(req.params.id));
      const fresh = await assertAgreementReader(req, reader);
      if (fresh.role !== reader.role) {
        res.status(403).end();
        return;
      }
      res.set({
        "Content-Type": "application/pdf",
        "Content-Disposition": attachment(document.name).replace(
          /^attachment;/,
          "inline;"
        ),
      });
      res.status(200).send(document.bytes);
    } catch (error) {
      if (!res.headersSent)
        res
          .status(errorStatus(error))
          .json({
            error: "The exact terms PDF is not available for this version.",
          });
    }
  });
}

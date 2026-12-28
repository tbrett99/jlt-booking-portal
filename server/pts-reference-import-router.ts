import {
  ptsReferenceImportApplySchema,
  ptsReferenceImportPrepareSchema,
} from "../shared/pts-reference-import";
import { adminProcedure } from "./_core/trpc";
import {
  applyPtsReferenceImport,
  preparePtsReferenceImport,
} from "./pts-reference-import";

/** Reference assignment only; deliberately separate from full booking updates. */
export const ptsReferenceImportProcedures = {
  preparePtsReferencesImport: adminProcedure
    .input(ptsReferenceImportPrepareSchema)
    .mutation(({ ctx, input }) =>
      preparePtsReferenceImport({ ...input, actorId: ctx.user.id })
    ),
  importPtsReferences: adminProcedure
    .input(ptsReferenceImportApplySchema)
    .mutation(({ ctx, input }) =>
      applyPtsReferenceImport({ ...input, actorId: ctx.user.id })
    ),
};

import { useEffect, useRef, useState } from "react";
import type { SupplierIncentive } from "@shared/supplier-incentives";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { PostComposer } from "@/pages/community/PostComposer";
import { sameAdmin, useOfferActor } from "./useOwnedQuery";

type CommunityDraft = {
  title: string;
  bodyHtml: string;
  category: "supplier_news_deals";
  supplierPostType: "deal";
};
export function ShareOffer({
  offer,
  disabled,
}: {
  offer: SupplierIncentive;
  disabled: boolean;
}) {
  const actor = useOfferActor();
  const utils = trpc.useUtils();
  const [draft, setDraft] = useState<CommunityDraft>();
  const [error, setError] = useState<string>();
  const [pending, setPending] = useState(false);
  const lock = useRef(false);
  const mounted = useRef(false);
  const owner = `${actor.key}:${offer.id}:${offer.updatedAt}:${offer.status}`;
  const live = useRef(owner);
  live.current = owner;
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const share = async () => {
    if (
      disabled ||
      lock.current ||
      !actor.fullAdmin ||
      offer.status !== "published"
    )
      return;
    lock.current = true;
    setPending(true);
    setError(undefined);
    const mine = owner;
    const owns = () => mounted.current && live.current === mine;
    try {
      const fresh = await utils.client.auth.me.query();
      if (!owns()) return;
      if (!sameAdmin(fresh, actor.user)) {
        setError(
          "Your full administrator session could not be verified. No community draft or post was created."
        );
        return;
      }
      const result =
        await utils.client.supplierIncentives.communityPreview.query({
          id: offer.id,
        });
      if (owns()) setDraft(result);
    } catch {
      if (owns())
        setError(
          "The saved published offer could not be prepared for community review. No post was created. Try explicitly again."
        );
    } finally {
      lock.current = false;
      if (mounted.current) setPending(false);
    }
  };
  if (!actor.fullAdmin || offer.status !== "published") return null;
  return (
    <section className="space-y-2" aria-label="Share saved offer to community">
      <Button
        type="button"
        variant="outline"
        disabled={disabled || pending}
        onClick={() => void share()}
      >
        {pending ? "Preparing community preview…" : "Share to community"}
      </Button>
      <p className="text-xs text-muted-foreground">
        Uses the saved published offer only. Unsaved offer edits are not
        included or saved implicitly. Review the new community draft and use its
        explicit Publish action; nothing is posted by opening it.
      </p>
      {error && <p role="alert">{error}</p>}
      {draft && (
        <PostComposer
          isAdmin
          newDraft={draft}
          onClose={() => setDraft(undefined)}
          onSuccess={() => setDraft(undefined)}
        />
      )}
    </section>
  );
}

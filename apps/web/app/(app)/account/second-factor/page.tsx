"use client";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { SetUpSecondFactor } from "@/components/second-factor";
import { Notice } from "@/components/ui/parts";
import { useSession } from "@/lib/session";

export default function SecondFactorSetUpPage() {
  const t = useTranslations("account.second");
  const router = useRouter();
  const { needsSecondFactor } = useSession();
  return (
    <div className="mx-auto grid w-full max-w-sm gap-6 py-6">
      {needsSecondFactor && <Notice>{t("needed")}</Notice>}
      <SetUpSecondFactor onDone={() => router.replace("/")} />
    </div>
  );
}

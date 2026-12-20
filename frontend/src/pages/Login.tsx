import { useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useMutation, useQuery } from "@tanstack/react-query";
import { ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { AuthShell } from "@/components/AuthShell";
import { apiGet, apiPost, errorMessage } from "@/lib/api";
import { beginSession } from "@/lib/session";
import { queryClient } from "@/lib/queryClient";
import { ME_KEY } from "@/hooks/useMe";
import type { LoginIn, MeOut, SetupStatusOut, SuperadminSetupIn } from "@/lib/types";
import { useNoIndex } from "@/lib/seo";

export function landingPathFor(me: MeOut): string {
  if (me.platform_role === "superadmin" && !me.org) return "/superadmin";
  return "/dashboard";
}

export default function Login() {
  useNoIndex("/connexion", "Connexion — PrintDrop");
  const navigate = useNavigate();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");

  const [setupMode, setSetupMode] = useState(false);
  const [setupToken, setSetupToken] = useState("");
  const [setupName, setSetupName] = useState("");
  const [setupEmail, setSetupEmail] = useState("");
  const [setupPassword, setSetupPassword] = useState("");
  const [setupError, setSetupError] = useState("");

  const setupStatusQ = useQuery({
    queryKey: ["auth-setup-status"],
    queryFn: () => apiGet<SetupStatusOut>("/auth/setup-status"),
    retry: false,
  });

  const login = useMutation({
    mutationFn: (body: LoginIn) => apiPost<MeOut>("/auth/login", body),
    onSuccess: (me) => {
      beginSession();
      queryClient.setQueryData(ME_KEY, me);
      toast.success(`Bienvenue, ${me.user.name}`);
      navigate(landingPathFor(me));
    },
    onError: (err) => setError(errorMessage(err, "Connexion impossible")),
  });

  const setupAdmin = useMutation({
    mutationFn: (body: SuperadminSetupIn) => apiPost<MeOut>("/auth/setup-superadmin", body),
    onSuccess: (me) => {
      beginSession();
      queryClient.setQueryData(ME_KEY, me);
      queryClient.invalidateQueries({ queryKey: ["auth-setup-status"] });
      toast.success("Compte super-administrateur créé et initialisation verrouillée.");
      navigate(landingPathFor(me));
    },
    onError: (err) => setSetupError(errorMessage(err, "Initialisation impossible")),
  });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setError("");
    login.mutate({ email, password });
  };

  const submitSetup = (e: FormEvent) => {
    e.preventDefault();
    setSetupError("");
    setupAdmin.mutate({
      setup_token: setupToken,
      name: setupName,
      email: setupEmail,
      password: setupPassword,
    });
  };

  const setupRequired = Boolean(setupStatusQ.data?.setup_required);
  const tokenConfigured = Boolean(setupStatusQ.data?.token_configured);

  return (
    <AuthShell
      title={setupMode && setupRequired ? "Initialisation Super-Administrateur" : "Connexion"}
      subtitle={
        setupMode && setupRequired
          ? "Création unique et définitive du premier compte administrateur PrintDrop."
          : "Accédez au tableau de bord de votre boutique."
      }
      aside={
        <>
          <p className="text-sm font-semibold tracking-[0.15em] text-sky-300 uppercase">Espace professionnel</p>
          <h2 className="mt-4 text-4xl leading-tight font-bold">Toutes vos commandes d'impression, au même endroit.</h2>
          <p className="mt-4 text-slate-300">Vos clients scannent, déposent et paient. Vous imprimez et encaissez — sans clé USB ni e-mail.</p>
        </>
      }
    >
      {setupRequired && !setupMode && (
        <div className="mb-6 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
          <div className="flex items-start gap-2.5">
            <ShieldCheck className="mt-0.5 size-4 shrink-0 text-amber-700" />
            <div className="space-y-1.5">
              <p className="font-semibold">Aucun super-administrateur configuré</p>
              <p className="text-xs text-amber-800">
                Pour une nouvelle installation, créez le compte super-administrateur unique à l'aide du jeton serveur{" "}
                <code className="font-mono">ADMIN_SETUP_TOKEN</code>.
              </p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setSetupMode(true)}
                className="mt-1 border-amber-300 bg-white text-amber-900 hover:bg-amber-100"
                data-testid="open-superadmin-setup-button"
              >
                Initialiser le super-administrateur
              </Button>
            </div>
          </div>
        </div>
      )}

      {setupMode && setupRequired ? (
        <form onSubmit={submitSetup} className="space-y-4" data-testid="superadmin-setup-form">
          {!tokenConfigured && (
            <p className="rounded-lg bg-rose-50 px-3 py-2 text-xs text-rose-700">
              ADMIN_SETUP_TOKEN n'est pas encore configuré sur le serveur (16 caractères minimum requis).
            </p>
          )}
          <div className="space-y-2">
            <Label htmlFor="setup-token">Jeton d'initialisation serveur (ADMIN_SETUP_TOKEN)</Label>
            <Input
              id="setup-token"
              type="password"
              required
              minLength={16}
              value={setupToken}
              onChange={(e) => setSetupToken(e.target.value)}
              className="h-11 font-mono"
              data-testid="setup-token-input"
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="setup-name">Nom complet</Label>
            <Input
              id="setup-name"
              type="text"
              required
              minLength={2}
              value={setupName}
              onChange={(e) => setSetupName(e.target.value)}
              className="h-11"
              data-testid="setup-name-input"
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="setup-email">Adresse e-mail administrateur</Label>
            <Input
              id="setup-email"
              type="email"
              required
              value={setupEmail}
              onChange={(e) => setSetupEmail(e.target.value)}
              className="h-11"
              data-testid="setup-email-input"
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="setup-password">Mot de passe (12 caractères min.)</Label>
            <Input
              id="setup-password"
              type="password"
              required
              minLength={12}
              value={setupPassword}
              onChange={(e) => setSetupPassword(e.target.value)}
              className="h-11"
              data-testid="setup-password-input"
            />
          </div>
          {setupError && <p className="rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-700">{setupError}</p>}
          <Button type="submit" className="h-11 w-full text-base" disabled={setupAdmin.isPending} data-testid="setup-submit-button">
            {setupAdmin.isPending ? "Création et verrouillage…" : "Créer le super-administrateur"}
          </Button>
          <Button type="button" variant="ghost" className="w-full" onClick={() => setSetupMode(false)}>
            Retour à la connexion boutique
          </Button>
        </form>
      ) : (
        <form onSubmit={submit} className="space-y-5" data-testid="login-form">
          <div className="space-y-2">
            <Label htmlFor="email">Adresse e-mail</Label>
            <Input id="email" type="email" autoComplete="email" required value={email}
              onChange={(e) => setEmail(e.target.value)} className="h-11" data-testid="login-email-input" />
          </div>
          <div className="space-y-2">
            <Label htmlFor="password">Mot de passe</Label>
            <Input id="password" type="password" autoComplete="current-password" required value={password}
              onChange={(e) => setPassword(e.target.value)} className="h-11" data-testid="login-password-input" />
          </div>
          {error && <p className="rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-700" data-testid="login-error">{error}</p>}
          <Button type="submit" className="h-11 w-full text-base" disabled={login.isPending} data-testid="login-submit-button">
            {login.isPending ? "Connexion…" : "Se connecter"}
          </Button>
        </form>
      )}
      <p className="mt-6 text-sm text-muted-foreground">
        Pas encore de compte ?{" "}
        <Link to="/inscription" className="font-semibold text-azure hover:underline" data-testid="login-register-link">
          Créer mon espace boutique
        </Link>
      </p>
    </AuthShell>
  );
}

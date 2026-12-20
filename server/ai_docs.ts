import { PDFDocument, StandardFonts, rgb } from "pdf-lib";

export const PRODOCONLINE_CATALOGUE_URL = "https://prodoconline.com/documents";

interface FieldDef {
  key: string;
  label: string;
  required: boolean;
  multiline: boolean;
  placeholder: string;
}

const f = (key: string, label: string, required = true, multiline = false, placeholder = ""): FieldDef => ({
  key,
  label,
  required,
  multiline,
  placeholder,
});

const NAME = f("full_name", "Vos nom et prénom");
const CONTACT = f("contact", "Vos coordonnées (adresse, téléphone, e-mail)", false, true);
const DETAILS = f("details", "Informations complémentaires", false, true, "Tout ce que l'IA doit savoir");
const RECIPIENT = f("recipient", "Destinataire (nom, organisme, adresse)", true, true);
const COMPANY = f("company", "Votre entreprise (nom, adresse, SIRET si disponible)", true, true);
const CLIENT = f("client", "Client (nom, adresse)", true, true);
const LINES = f("lines", "Prestations / articles (description, quantité, prix)", true, true, "Ex : Création logo — 1 — 300 €");

export interface AiTemplate {
  code: string;
  name: string;
  category: string;
  fields: FieldDef[];
}

export const AI_DOC_TEMPLATES: AiTemplate[] = [
  {
    code: "cv",
    name: "CV professionnel",
    category: "Documents personnels",
    fields: [
      NAME,
      CONTACT,
      f("target", "Poste visé"),
      f("experience", "Expériences (poste, entreprise, dates, missions)", true, true),
      f("education", "Formation", true, true),
      f("skills", "Compétences et langues", false, true),
    ],
  },
  {
    code: "cover_letter",
    name: "Lettre de motivation",
    category: "Documents personnels",
    fields: [
      NAME,
      CONTACT,
      f("company_target", "Entreprise et poste visés"),
      f("motivation", "Pourquoi ce poste ? Vos atouts", true, true),
      DETAILS,
    ],
  },
  {
    code: "resignation",
    name: "Lettre de démission",
    category: "Documents personnels",
    fields: [
      NAME,
      CONTACT,
      f("employer", "Employeur (nom, adresse)", true, true),
      f("position", "Votre poste"),
      f("notice", "Date de départ souhaitée / préavis"),
      DETAILS,
    ],
  },
  {
    code: "admin_letter",
    name: "Lettre administrative",
    category: "Documents personnels",
    fields: [
      NAME,
      CONTACT,
      RECIPIENT,
      f("subject", "Objet de la lettre"),
      f("request", "Votre demande en quelques mots", true, true),
      f("reference", "Référence de dossier (n° allocataire, fiscal…)", false),
    ],
  },
  {
    code: "invoice",
    name: "Facture",
    category: "Documents professionnels",
    fields: [
      COMPANY,
      CLIENT,
      f("number", "Numéro et date de la facture"),
      LINES,
      f("vat", "TVA (taux, ou « TVA non applicable, art. 293 B du CGI »)"),
      f("payment", "Conditions de paiement", false),
    ],
  },
  {
    code: "quote",
    name: "Devis",
    category: "Documents professionnels",
    fields: [
      COMPANY,
      CLIENT,
      f("number", "Numéro et date du devis"),
      LINES,
      f("vat", "TVA (taux ou mention d'exonération)"),
      f("validity", "Durée de validité et conditions", false),
    ],
  },
  {
    code: "business_letter",
    name: "Lettre commerciale",
    category: "Documents professionnels",
    fields: [
      COMPANY,
      RECIPIENT,
      f("subject", "Objet"),
      f("message", "Message à transmettre (offre, relance, information…)", true, true),
    ],
  },
  {
    code: "business_proposal",
    name: "Proposition commerciale",
    category: "Documents professionnels",
    fields: [
      COMPANY,
      CLIENT,
      f("need", "Besoin du client", true, true),
      f("solution", "Votre solution et ses avantages", true, true),
      f("price", "Prix et délais", true, true),
    ],
  },
  {
    code: "business_plan",
    name: "Business plan",
    category: "Documents professionnels",
    fields: [
      f("project", "Nom et description du projet", true, true),
      f("market", "Marché et clientèle visée", true, true),
      f("strategy", "Stratégie commerciale", true, true),
      f("finance", "Budget, financement, prévisions", true, true),
      f("team", "Porteur(s) du projet", false, true),
    ],
  },
  {
    code: "complaint",
    name: "Lettre de réclamation",
    category: "Documents administratifs",
    fields: [
      NAME,
      CONTACT,
      RECIPIENT,
      f("issue", "Problème rencontré (dates, références, montants)", true, true),
      f("expected", "Ce que vous demandez"),
    ],
  },
  {
    code: "certificate",
    name: "Attestation simple",
    category: "Documents administratifs",
    fields: [
      f("issuer", "Personne qui atteste (nom, qualité, adresse)", true, true),
      f("beneficiary", "Personne concernée"),
      f("facts", "Ce qui est attesté", true, true),
      f("place_date", "Lieu et date"),
    ],
  },
  {
    code: "contract",
    name: "Contrat simple",
    category: "Documents administratifs",
    fields: [
      f("party_a", "Partie 1 (nom, adresse)", true, true),
      f("party_b", "Partie 2 (nom, adresse)", true, true),
      f("object", "Objet du contrat", true, true),
      f("terms", "Prix, durée, obligations", true, true),
      DETAILS,
    ],
  },
];

export const AI_TEMPLATE_BY_CODE = new Map(AI_DOC_TEMPLATES.map((t) => [t.code, t]));

export function generateAiDocDraft(template: AiTemplate, values: Record<string, string>): { title: string; body: string } {
  for (const field of template.fields) {
    if (field.required && !(values[field.key] || "").trim()) {
      throw new Error(`Champ requis : ${field.label}`);
    }
  }
  const sections: string[] = [];
  for (const field of template.fields) {
    const val = (values[field.key] || "").trim();
    if (val) {
      sections.push(`## ${field.label}\n${val}`);
    }
  }
  if (!sections.length) {
    sections.push("Document rédigé avec les informations fournies.\n[à compléter]");
  }
  const titleBase =
    (values.subject || values.target || values.project || values.full_name || template.name).trim().slice(0, 120) ||
    template.name;
  return {
    title: `${template.name} — ${titleBase}`.slice(0, 150),
    body: sections.join("\n\n"),
  };
}

function wrapText(text: string, maxChars: number): string[] {
  const out: string[] = [];
  for (const rawLine of text.split("\n")) {
    const words = rawLine.trim().split(/\s+/);
    let line = "";
    for (const w of words) {
      if (!w) continue;
      if ((line + " " + w).trim().length > maxChars) {
        if (line) out.push(line);
        line = w;
      } else {
        line = line ? `${line} ${w}` : w;
      }
    }
    if (line) out.push(line);
  }
  return out;
}

function safeWinAnsi(text: string): string {
  return text
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/\u2014/g, "-")
    .replace(/\u2013/g, "-")
    .replace(/\u2026/g, "...")
    .replace(/\u20AC/g, "EUR")
    .replace(/[^\x20-\xFF\n]/g, " ");
}

export async function renderAiDocPdf(title: string, body: string): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const fontReg = await doc.embedFont(StandardFonts.Helvetica);
  const fontBold = await doc.embedFont(StandardFonts.HelveticaBold);
  const pageW = 595.28;
  const pageH = 841.89;
  const margin = 56;
  let page = doc.addPage([pageW, pageH]);
  let y = pageH - margin;

  const ensureSpace = (needed: number) => {
    if (y - needed < margin) {
      page = doc.addPage([pageW, pageH]);
      y = pageH - margin;
    }
  };

  for (const line of wrapText(safeWinAnsi(title), 62)) {
    ensureSpace(24);
    page.drawText(line, { x: margin, y, size: 16, font: fontBold, color: rgb(0.05, 0.1, 0.2) });
    y -= 22;
  }
  y -= 8;

  for (const block of safeWinAnsi(body).replace(/\r/g, "").split(/\n\s*\n/)) {
    for (const raw of block.split("\n")) {
      const t = raw.trim();
      if (!t) continue;
      if (t.startsWith("## ")) {
        y -= 6;
        for (const l of wrapText(t.slice(3), 75)) {
          ensureSpace(18);
          page.drawText(l, { x: margin, y, size: 12, font: fontBold, color: rgb(0.05, 0.15, 0.36) });
          y -= 16;
        }
      } else if (t.startsWith("- ")) {
        for (const l of wrapText(`• ${t.slice(2)}`, 82)) {
          ensureSpace(15);
          page.drawText(l, { x: margin + 10, y, size: 10.5, font: fontReg, color: rgb(0.1, 0.12, 0.16) });
          y -= 14;
        }
      } else {
        for (const l of wrapText(t, 85)) {
          ensureSpace(15);
          page.drawText(l, { x: margin, y, size: 10.5, font: fontReg, color: rgb(0.1, 0.12, 0.16) });
          y -= 14;
        }
      }
    }
    y -= 6;
  }

  return doc.save();
}

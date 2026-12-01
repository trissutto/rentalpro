/**
 * Recibo em PDF (comissão de colaborador, pagamento de diarista, repasse).
 *
 * Usa o mesmo caminho do contrato — python3 com reportlab, que já está na
 * imagem — com uma diferença que vale explicar: o script Python é texto fixo e
 * os dados chegam num arquivo JSON ao lado.
 *
 * A rota do contrato monta o script interpolando os valores dentro do código
 * Python e escapando cada um à mão. Funciona, mas é um escape a cada campo
 * novo, e o dia em que alguém esquecer um, o nome de um hóspede passa a ser
 * código. Aqui não há nada para esquecer: o Python não vê texto do sistema,
 * vê um arquivo de dados.
 */
import { execFileSync } from "child_process";
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";

export interface LinhaRecibo {
  rotulo: string;
  valor: string;
  /** Destaca a linha (o valor final do recibo). */
  destaque?: boolean;
}

export interface Recibo {
  /** "RECIBO DE COMISSÃO", "RECIBO DE PAGAMENTO"… */
  titulo: string;
  /** Uma linha logo abaixo do título, dizendo do que se trata. */
  subtitulo?: string;
  /** Quem recebe. */
  recebedor: { nome: string; documento?: string | null };
  /** Quem paga. */
  pagador: string;
  /** Valor em número e por extenso curto (ex.: "R$ 1.225,00"). */
  valor: string;
  /** Do que se refere, em texto corrido. */
  referencia: string;
  /** Detalhamento: base de cálculo, percentual, reserva, imóvel… */
  linhas: LinhaRecibo[];
  /** Data do pagamento, já formatada. */
  data: string;
  /** Rodapé: identificação do documento. */
  rodape: string;
}

const SCRIPT = String.raw`
import json, sys
from xml.sax.saxutils import escape
from reportlab.lib.pagesizes import A4
from reportlab.lib.units import mm
from reportlab.lib import colors
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.enums import TA_CENTER, TA_RIGHT
from reportlab.platypus import SimpleDocTemplate, Paragraph, Spacer, Table, TableStyle

dados = json.load(open(sys.argv[1], encoding="utf-8"))
saida = sys.argv[2]

# Paragraph do reportlab interpreta marcacao: <b>, <i> e tambem <img src=...>,
# que faria o PDF buscar um arquivo ou uma URL. Nenhum texto que veio do banco
# pode chegar cru ali — o nome do hospede, por exemplo, e digitado no
# formulario publico. Toda interpolacao passa por esc(); as unicas tags que
# sobrevivem sao as escritas aqui, no codigo.
def esc(valor):
    return escape("" if valor is None else str(valor))

TINTA = colors.HexColor("#0f1d26")
FRACA = colors.HexColor("#5a6b77")
LINHA = colors.HexColor("#dde5ea")
ACENTO = colors.HexColor("#0f766e")

titulo_s = ParagraphStyle("titulo", fontName="Helvetica-Bold", fontSize=16, textColor=TINTA, spaceAfter=2, alignment=TA_CENTER)
sub_s = ParagraphStyle("sub", fontName="Helvetica", fontSize=9, textColor=FRACA, spaceAfter=14, alignment=TA_CENTER)
corpo_s = ParagraphStyle("corpo", fontName="Helvetica", fontSize=10.5, textColor=TINTA, leading=16, spaceAfter=10)
valor_s = ParagraphStyle("valor", fontName="Helvetica-Bold", fontSize=20, textColor=ACENTO, alignment=TA_CENTER, spaceAfter=4)
rotulo_s = ParagraphStyle("rotulo", fontName="Helvetica", fontSize=7.5, textColor=FRACA, alignment=TA_CENTER, spaceAfter=14)
cell_s = ParagraphStyle("cell", fontName="Helvetica", fontSize=9.5, textColor=TINTA, leading=13)
cell_b = ParagraphStyle("cellb", fontName="Helvetica-Bold", fontSize=9.5, textColor=TINTA, leading=13)
ass_s = ParagraphStyle("ass", fontName="Helvetica", fontSize=8.5, textColor=FRACA, alignment=TA_CENTER)
pe_s = ParagraphStyle("pe", fontName="Helvetica", fontSize=7.5, textColor=FRACA, alignment=TA_CENTER)

doc = SimpleDocTemplate(saida, pagesize=A4, leftMargin=22*mm, rightMargin=22*mm, topMargin=20*mm, bottomMargin=18*mm,
                        title=str(dados["titulo"]), author=str(dados["pagador"]))
story = []

story.append(Paragraph(esc(dados["titulo"]), titulo_s))
if dados.get("subtitulo"):
    story.append(Paragraph(esc(dados["subtitulo"]), sub_s))
else:
    story.append(Spacer(1, 10))

story.append(Paragraph(esc(dados["valor"]), valor_s))
story.append(Paragraph("VALOR RECEBIDO", rotulo_s))

doc_rec = dados["recebedor"].get("documento")
quem = esc(dados["recebedor"]["nome"]) + ((", CPF/CNPJ " + esc(doc_rec)) if doc_rec else "")
story.append(Paragraph(
    "Recebi de <b>" + esc(dados["pagador"]) + "</b> a quantia de <b>" + esc(dados["valor"]) + "</b>, "
    "referente a " + esc(dados["referencia"]) + ", dando plena e geral quitação do valor acima.", corpo_s))

linhas = [[Paragraph(esc(l["rotulo"]), cell_s), Paragraph(esc(l["valor"]), cell_b if l.get("destaque") else cell_s)]
          for l in dados["linhas"]]
if linhas:
    tabela = Table(linhas, colWidths=[62*mm, None])
    estilo = [
        ("GRID", (0, 0), (-1, -1), 0.4, LINHA),
        ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
        ("TOPPADDING", (0, 0), (-1, -1), 5),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 5),
        ("LEFTPADDING", (0, 0), (-1, -1), 7),
        ("RIGHTPADDING", (0, 0), (-1, -1), 7),
        ("BACKGROUND", (0, 0), (0, -1), colors.HexColor("#f2f5f7")),
    ]
    for i, l in enumerate(dados["linhas"]):
        if l.get("destaque"):
            estilo.append(("BACKGROUND", (1, i), (1, i), colors.HexColor("#e7f5ef")))
    tabela.setStyle(TableStyle(estilo))
    story.append(tabela)

story.append(Spacer(1, 22))
story.append(Paragraph("Itanhaém/SP, " + esc(dados["data"]), ParagraphStyle("data", parent=corpo_s, alignment=TA_RIGHT)))
story.append(Spacer(1, 26))

assinaturas = Table([
    ["", ""],
    [Paragraph(quem, ass_s), Paragraph(esc(dados["pagador"]), ass_s)],
], colWidths=[None, None], rowHeights=[16*mm, None])
assinaturas.setStyle(TableStyle([
    ("LINEABOVE", (0, 1), (0, 1), 0.6, TINTA),
    ("LINEABOVE", (1, 1), (1, 1), 0.6, TINTA),
    ("LEFTPADDING", (0, 0), (-1, -1), 10),
    ("RIGHTPADDING", (0, 0), (-1, -1), 10),
    ("TOPPADDING", (0, 1), (-1, 1), 4),
]))
story.append(assinaturas)

story.append(Spacer(1, 18))
story.append(Paragraph(esc(dados["rodape"]), pe_s))

doc.build(story)
`;

/**
 * Gera o PDF. Lança se o python ou o reportlab não estiverem disponíveis — quem
 * chama devolve 503, porque é problema do servidor, não do pedido.
 */
export function gerarRecibo(recibo: Recibo): Buffer {
  const pasta = mkdtempSync(join(tmpdir(), "recibo-"));
  try {
    const script = join(pasta, "recibo.py");
    const dados = join(pasta, "dados.json");
    const pdf = join(pasta, "recibo.pdf");
    writeFileSync(script, SCRIPT, "utf-8");
    // Os dados vão como JSON: nada do que o sistema guardou entra no código.
    writeFileSync(dados, JSON.stringify(recibo), "utf-8");
    execFileSync("python3", [script, dados, pdf], { timeout: 30000, stdio: ["ignore", "ignore", "pipe"] });
    return readFileSync(pdf);
  } finally {
    rmSync(pasta, { recursive: true, force: true });
  }
}

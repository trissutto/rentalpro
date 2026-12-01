/**
 * Marcação injetada nos PDFs.
 *
 * O `Paragraph` do reportlab interpreta marcação: `<b>`, `<i>` e também
 * `<img src=...>`, que faz a geração do PDF buscar um arquivo do servidor ou
 * uma URL. Nada que veio do banco pode chegar cru ali — o nome do hóspede é
 * digitado no formulário público de reserva, sem login.
 *
 * Não há python nem reportlab no ambiente de teste, então aqui não se gera PDF:
 * confere-se que nenhum valor interpolado chega a um `Paragraph` sem passar
 * pelo escape. É um teste de estrutura, e é o que pega a regressão no dia em
 * que alguém acrescentar um campo novo ao recibo.
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const raiz = path.resolve(__dirname, "..");
const ler = (...partes) => fs.readFileSync(path.resolve(raiz, ...partes), "utf8");

test("no recibo, todo valor que vai para um Paragraph passa pelo escape", () => {
  const fonte = ler("src", "lib", "pdf-recibo.ts");

  assert.match(fonte, /from xml\.sax\.saxutils import escape/, "o escape do reportlab tem de ser importado");
  assert.match(fonte, /def esc\(valor\):/, "o helper de escape tem de existir");

  // Cada Paragraph(...) do script: ou só tem literal, ou passa por esc().
  const chamadas = [...fonte.matchAll(/Paragraph\(([^\n]*)/g)].map(achado => achado[1]);
  assert.ok(chamadas.length >= 6, "a leitura do script quebrou: nenhum Paragraph encontrado");

  for (const chamada of chamadas) {
    const usaDados = /dados\[|dados\.get|l\["/.test(chamada);
    if (!usaDados) continue;
    assert.match(chamada, /esc\(/,
      `este Paragraph interpola dados sem escapar — um valor com <img src=…> seria interpretado:\n  ${chamada}`);
  }

  // `quem` é montado fora da chamada; o escape tem de estar na montagem.
  assert.match(fonte, /quem = esc\(dados\["recebedor"\]\["nome"\]\)/, "o nome de quem recebe tem de ser escapado");
});

test("o contrato escapa marcação, não só as aspas do literal Python", () => {
  const fonte = ler("src", "app", "api", "public", "contract", "[code]", "route.ts");

  const helper = fonte.match(/const safe = \(s: string \| null \| undefined\) =>([\s\S]{0,400}?);\n/);
  assert.ok(helper, "o helper safe() mudou de forma — reveja este teste junto");
  const corpo = helper[1];

  // Duas camadas: sair do literal Python e sair da marcação do reportlab.
  for (const [nome, padrao] of [
    ["barra invertida", /\\\\/],
    ["aspa simples", /'/],
    ["quebra de linha", /\\n/],
  ]) {
    assert.ok(padrao.test(corpo), `safe() precisa escapar ${nome}`);
  }
  assert.match(corpo, /&amp;/, "safe() precisa escapar & (antes dos outros, senão escapa duas vezes)");
  assert.match(corpo, /&lt;/, "safe() precisa escapar < — é por aí que entra <img src=…>");
  assert.match(corpo, /&gt;/, "safe() precisa escapar >");

  // A ordem importa: & primeiro, senão "&lt;" vira "&amp;lt;".
  assert.ok(corpo.indexOf("&amp;") < corpo.indexOf("&lt;"), "escape o & antes do <");
});

test("o nome do hóspede passa pelo escape em todo lugar do contrato", () => {
  const fonte = ler("src", "app", "api", "public", "contract", "[code]", "route.ts");
  // Campos preenchidos pelo próprio hóspede, sem login, no check-in online e
  // no formulário público de reserva.
  for (const campo of ["r.guestName", "r.guestEmail", "r.guestPhone"]) {
    const usos = [...fonte.matchAll(new RegExp("\\$\\{([^}]*" + campo.replace(".", "\\.") + "[^}]*)\\}", "g"))];
    assert.ok(usos.length > 0, `${campo} não aparece mais no contrato — reveja este teste`);
    for (const [, expressao] of usos) {
      assert.match(expressao, /safe\(/,
        `${campo} entra no script do PDF sem escape: \${${expressao}}`);
    }
  }
});

test("a versão do reportlab fica presa acima da que avaliava expressões em <para>", () => {
  const dockerfile = ler("Dockerfile");
  const instalacao = dockerfile.match(/pip3 install[^\n]*reportlab[^\n]*/);
  assert.ok(instalacao, "o reportlab não é mais instalado no Dockerfile — reveja este teste");
  assert.match(instalacao[0], /reportlab>=\d/, "a versão do reportlab tem de ter um piso, não ficar solta");
});

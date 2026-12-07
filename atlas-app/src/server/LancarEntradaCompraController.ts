// Control - LancarEntradaCompraController (RF_F2 - Lançar entrada de compras)
//
// - Não se auto-instancia: quem usa o Controller (a rota) cria com `new`. Também não chama outro Controller.
// - Façade: a View (via rotas /api/compras) só conhece estes métodos.
// - Abre e mantém a conexão com o banco (Database, Singleton) e controla a transação
//   (tudo grava ou nada grava).
// - Instancia os Models: Compra, ItemCompra, Produto e MovimentacaoEstoque (Model não instancia Model).
// - Faz o LOOP dos itens: cada ItemCompra grava a si mesmo (item.incluir). O Controller nunca acessa o DAO:
//   quem cria o CompraDAO são os Models Compra e ItemCompra (padrão da Cotação do Victor).
import { Database } from './db/Database';
import type { ExecutorSQL } from './dao/tipos';
import { Compra, MENSAGEM_NF_DUPLICADA, type CompraAtributos, type CompraRegistro } from './model/Compra';
import { ItemCompra } from './model/ItemCompra';
import { Produto } from './model/Produto';
import { MovimentacaoEstoque } from './model/MovimentacaoEstoque';
import { FiltroCompra, type FiltroCompraAtributos } from './model/FiltroCompra';
import { ErroNaoEncontrado, ErroRegraDeNegocio, ErroValidacao, type ErrosDeCampo } from './erros';

const MENSAGEM_CAMPOS_INVALIDOS = 'Corrija os campos destacados.';
const MENSAGEM_COMPRA_NAO_ENCONTRADA = 'Compra não encontrada.';
const ID_MAXIMO = 2_147_483_647;

function lancarSeTiverErros(erros: ErrosDeCampo): void {
  if (Object.keys(erros).length > 0) {
    throw new ErroValidacao(MENSAGEM_CAMPOS_INVALIDOS, erros);
  }
}

function comoObjeto(dados: unknown): Partial<CompraAtributos> {
  if (typeof dados !== 'object' || dados === null || Array.isArray(dados)) {
    throw new ErroValidacao('Dados inválidos.');
  }
  return dados as Partial<CompraAtributos>;
}

function validarIdCompra(id: unknown): number {
  const num =
    typeof id === 'number' ? id : typeof id === 'string' && /^\d{1,10}$/.test(id.trim()) ? Number(id.trim()) : NaN;
  if (!Number.isInteger(num) || num <= 0 || num > ID_MAXIMO) {
    throw new ErroNaoEncontrado(MENSAGEM_COMPRA_NAO_ENCONTRADA);
  }
  return num;
}

export class LancarEntradaCompraController {
  // conexão com o banco, aberta e mantida pelo Controller
  private readonly conexao: Database;

  constructor() {
    this.conexao = Database.getInstancia();
  }

  /** Consulta com 3 filtros: nota fiscal, fornecedor e período. */
  async consultar(dadosFiltro: FiltroCompraAtributos = {}): Promise<CompraRegistro[]> {
    const filtro = new FiltroCompra(dadosFiltro);
    lancarSeTiverErros(filtro.validar());
    return Compra.consultar(this.conexao, filtro);
  }

  /**
   * Passos 8 a 11 do fluxo básico: a tela só chama depois que o gerente confirmou (passos 6 e 7).
   * Valida tudo (inclusive item duplicado) e só então grava a compra (com o gerente que a lançou),
   * os itens e a entrada no estoque, numa transação só. `gerenteId` é o gerente autenticado, vindo da rota.
   */
  async registrar(dados: unknown, gerenteId: number): Promise<Compra> {
    const d = comoObjeto(dados);
    // o Controller instancia os itens e entrega a lista para a Compra
    const itensInstanciados = Array.isArray(d.itens) ? d.itens.map((itemBruto) => new ItemCompra(itemBruto)) : undefined;
    const compra = new Compra(d, itensInstanciados);
    lancarSeTiverErros(compra.validar());

    // fluxo 2.1: nota fiscal já registrada
    if (await compra.existeNotaFiscalIgual(this.conexao)) {
      throw new ErroValidacao(MENSAGEM_NF_DUPLICADA, { numeroNF: MENSAGEM_NF_DUPLICADA });
    }

    await this.conexao.comTransacao(async (cliente) => {
      await compra.incluir(cliente, gerenteId);
      const compraId = compra.getId()!;

      // LOOP no Controller: dá entrada no estoque (RF_F1) e o ItemCompra grava a si mesmo
      for (const [indice, item] of compra.getItens().entries()) {
        await this.darEntradaNoEstoque(cliente, item, indice, `Compra #${compraId} - NF ${compra.getNumeroNF()}`);
        await item.incluir(cliente, compraId);
      }
    });
    return compra;
  }

  /**
   * Excluir compra lançada errada. Na mesma transação: estorna do estoque o que a compra somou
   * (uma SAÍDA por item, com origem "Estorno...") e apaga a compra e os itens dela.
   * Se parte do estoque já foi usada (cardápio, evento...), recusa e nada muda.
   */
  async excluir(idRecebido: unknown): Promise<void> {
    const id = validarIdCompra(idRecebido);

    await this.conexao.comTransacao(async (cliente) => {
      const itens = await Compra.buscarItensParaExcluir(cliente, id);
      if (itens.length === 0) throw new ErroNaoEncontrado(MENSAGEM_COMPRA_NAO_ENCONTRADA);

      for (const item of itens) {
        const produto = new Produto({ id: item.produtoId, nome: '', categoria: '', unidadeMedida: '' });
        if (!(await produto.carregarParaAtualizarEstoque(cliente))) {
          throw new ErroNaoEncontrado('Produto da compra não encontrado.');
        }
        const movimentacao = new MovimentacaoEstoque({
          produtoId: item.produtoId,
          tipo: 'SAIDA',
          quantidade: item.quantidade,
          origem: `Estorno da compra #${id} - NF ${item.numeroNF}`,
        });
        if (!produto.atualizQuantidade(movimentacao.getQuantidade(), 'SAIDA')) {
          throw new ErroRegraDeNegocio(
            `Não é possível excluir: parte de "${produto.getNome()}" já foi usada (estoque atual ${produto.getQuantidadeEstoque()}, a compra deu entrada de ${item.quantidade}).`
          );
        }
        await produto.salvarEstoque(cliente);
        await movimentacao.registrar(cliente);
      }

      await Compra.excluir(cliente, id);
    });
  }

  /** RF_F1: carrega o produto (travando a linha), soma a quantidade, salva o estoque e registra o histórico. */
  private async darEntradaNoEstoque(cliente: ExecutorSQL, item: ItemCompra, indice: number, origem: string): Promise<void> {
    const produto = new Produto({ id: item.getProdutoId(), nome: '', categoria: '', unidadeMedida: '' });
    // fluxo 3.1: produto não cadastrado
    if (!(await produto.carregarParaAtualizarEstoque(cliente))) {
      throw new ErroValidacao('Produto não cadastrado.', {
        [`item.${indice}.produto`]: 'Produto não cadastrado: cadastre-o em Produtos antes de lançar a compra.',
      });
    }
    const movimentacao = new MovimentacaoEstoque({
      produtoId: item.getProdutoId(),
      tipo: 'ENTRADA',
      quantidade: item.getQuantidade(),
      origem,
      dataValidade: item.getDataValidade(),
    });
    produto.atualizQuantidade(movimentacao.getQuantidade(), 'ENTRADA', movimentacao.getDataValidadeIso());
    await produto.salvarEstoque(cliente);
    await movimentacao.registrar(cliente);
  }
}

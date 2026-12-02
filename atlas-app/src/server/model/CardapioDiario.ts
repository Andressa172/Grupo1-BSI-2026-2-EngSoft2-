// Model - CardapioDiario (RF_F10 - Criar Cardápio Diário)
// Guarda o cardápio e os alimentos usados, valida tudo e persiste criando o CardapioDiarioDAO
// com a conexão que recebe do Controller (dentro de uma transação).
import type { ErrosDeCampo } from '../erros';
import { ErroNaoEncontrado, ErroRegraDeNegocio, ErroValidacao } from '../erros';
import type { ExecutorSQL } from '../dao/tipos';
import { CardapioDiarioDAO, type CardapioRegistro, type ItemCardapioRegistrado } from '../dao/CardapioDiarioDAO';
import type { FiltroCardapio } from './FiltroCardapio';
import { ItemCardapio } from './ItemCardapio';
import { MovimentacaoEstoque } from './MovimentacaoEstoque';
import { dataValida, hoje, parseData, paraIso, textoSeguro } from './datasBR';

export type TipoRefeicao = 'CAFE_DA_MANHA' | 'ALMOCO' | 'LANCHE' | 'JANTAR';
export const TIPOS_REFEICAO: TipoRefeicao[] = ['CAFE_DA_MANHA', 'ALMOCO', 'LANCHE', 'JANTAR'];

export interface CardapioDiarioAtributos {
  data: string; // dd/mm/aaaa
  tipoRefeicao: string;
  itens: unknown;
}

const MAXIMO_ITENS = 50;

export class CardapioDiario {
  private id?: number;
  private readonly data: Date;
  private readonly tipoRefeicao: TipoRefeicao | '';
  private readonly itens: ItemCardapio[];
  private readonly itensEmFormatoInvalido: boolean;

  constructor(atributos: Partial<CardapioDiarioAtributos>) {
    this.data = parseData(atributos.data);
    const tipo = textoSeguro(atributos.tipoRefeicao);
    this.tipoRefeicao = (TIPOS_REFEICAO as readonly string[]).includes(tipo) ? (tipo as TipoRefeicao) : '';
    this.itensEmFormatoInvalido = atributos.itens !== undefined && !Array.isArray(atributos.itens);
    const itensBrutos = Array.isArray(atributos.itens)
      ? atributos.itens.slice(0, MAXIMO_ITENS + 1).map((i) => new ItemCardapio(i))
      : [];
    this.itens = CardapioDiario.somarItensRepetidos(itensBrutos);
  }


  private static somarItensRepetidos(itens: ItemCardapio[]): ItemCardapio[] {
    const somados: ItemCardapio[] = [];
    const indicePorProduto = new Map<number, number>();

    for (const item of itens) {
      if (Number.isInteger(item.getProdutoId())) {
        const indiceExistente = indicePorProduto.get(item.getProdutoId());
        if (indiceExistente !== undefined) {
          const existente = somados[indiceExistente];
          somados[indiceExistente] = new ItemCardapio({
            produtoId: existente.getProdutoId(),
            quantidadeUtilizada: existente.getQuantidadeUtilizada() + item.getQuantidadeUtilizada(),
          });
          continue;
        }
        indicePorProduto.set(item.getProdutoId(), somados.length);
      }
      somados.push(item);
    }

    return somados;
  }

  getId(): number | undefined {
    return this.id;
  }

  getData(): Date {
    return this.data;
  }

  getTipoRefeicao(): TipoRefeicao | '' {
    return this.tipoRefeicao;
  }

  getItens(): readonly ItemCardapio[] {
    return this.itens;
  }

  validar(): ErrosDeCampo {
    const erros: ErrosDeCampo = {};

    if (!dataValida(this.data)) {
      erros.data = 'Data inválida: use o formato dd/mm/aaaa.';
    } else if (paraIso(this.data) < paraIso(hoje())) {
      erros.data = 'Data inválida: não é possível cadastrar ou alterar um cardápio para uma data que já passou.';
    }

    if (this.tipoRefeicao === '') {
      erros.tipoRefeicao = 'Selecione o tipo de refeição.';
    }

    if (this.itensEmFormatoInvalido || this.itens.length === 0) {
      erros.itens = 'Informe ao menos um alimento no cardápio.';
    } else if (this.itens.length > MAXIMO_ITENS) {
      erros.itens = `Um cardápio pode ter no máximo ${MAXIMO_ITENS} itens.`;
    } else {
      this.itens.forEach((item, i) => {
        const errosItem = item.validar();
        for (const campo of Object.keys(errosItem)) erros[`item.${i}.${campo}`] = errosItem[campo];
      });
    }

    return erros;
  }

  // ------------------------------ persistência ------------------------------

  /** Grava o cardápio (os itens e a saída no estoque, RF_F1, ficam a cargo do Controller). Dentro de uma transação. */
  async incluir(conexao: ExecutorSQL): Promise<void> {
    const dao = new CardapioDiarioDAO(conexao);

    if (await dao.existeParaDataETipo(paraIso(this.data), this.tipoRefeicao as TipoRefeicao)) {
      throw new ErroValidacao('Cardápio duplicado.', {
        data: 'Já existe um cardápio cadastrado para esta data e tipo de refeição.',
      });
    }

    this.id = await dao.inserirCardapio(paraIso(this.data), this.tipoRefeicao as TipoRefeicao);
  }

  /**
   * Atualiza o cardápio e apaga os itens antigos. O Controller já estornou o estoque dos itens
   * antigos e registra os novos depois. Deve rodar dentro de uma transação.
   */
  async alterar(conexao: ExecutorSQL, id: number): Promise<void> {
    const dao = new CardapioDiarioDAO(conexao);
    const dataAtual = await dao.buscarData(id);
    if (dataAtual === null) {
      throw new ErroNaoEncontrado('Cardápio não encontrado.');
    }
    if (dataAtual < paraIso(hoje())) {
      throw new ErroRegraDeNegocio('Não é possível alterar um cardápio de uma data que já passou.');
    }
    if (await dao.existeParaDataETipo(paraIso(this.data), this.tipoRefeicao as TipoRefeicao, id)) {
      throw new ErroValidacao('Cardápio duplicado.', {
        data: 'Já existe um cardápio cadastrado para esta data e tipo de refeição.',
      });
    }

    await dao.excluirItens(id);
    await dao.atualizarCardapio(id, paraIso(this.data), this.tipoRefeicao as TipoRefeicao);
    this.id = id;
  }

  /** Exclui o cardápio (cascata remove os itens). O Controller já estornou o estoque. */
  static async excluir(conexao: ExecutorSQL, id: number): Promise<void> {
    const dao = new CardapioDiarioDAO(conexao);
    const dataAtual = await dao.buscarData(id);
    if (dataAtual === null) {
      throw new ErroNaoEncontrado('Cardápio não encontrado.');
    }
    if (dataAtual < paraIso(hoje())) {
      throw new ErroRegraDeNegocio('Não é possível excluir um cardápio de uma data que já passou.');
    }
    if (!(await dao.excluirCardapio(id))) {
      throw new ErroNaoEncontrado('Cardápio não encontrado.');
    }
  }

  /** Itens já gravados no cardápio, para o Controller estornar o estoque. */
  static async listarItens(conexao: ExecutorSQL, cardapioId: number): Promise<ItemCardapioRegistrado[]> {
    return new CardapioDiarioDAO(conexao).listarItens(cardapioId);
  }

  /** Origem registrada no histórico de estoque para as saídas deste cardápio. */
  getOrigemEstoque(): string {
    return `Cardápio diário de ${paraIso(this.data)} (${this.tipoRefeicao})`;
  }

  /** O cardápio só aceita produtos cadastrados da categoria Alimento. */
  private async verificarItem(conexao: ExecutorSQL, item: ItemCardapio): Promise<'ok' | 'categoria' | 'produto'> {
    const categoria = await new CardapioDiarioDAO(conexao).buscarCategoriaProduto(item.getProdutoId());
    if (categoria === null) return 'produto';
    if (categoria !== 'Alimento') return 'categoria';
    return 'ok';
  }

  /**
   * Grava um item do cardápio e dá a saída dele no estoque (RF_F1), na mesma transação.
   * Só permite produtos da categoria Alimento e com saldo suficiente.
   */
  async incluirItem(conexao: ExecutorSQL, item: ItemCardapio, indice: number): Promise<void> {
    let motivo: 'ok' | 'categoria' | 'produto' | 'estoque' = await this.verificarItem(conexao, item);
    if (motivo === 'ok') {
      const resultado = await new MovimentacaoEstoque({
        produtoId: item.getProdutoId(),
        tipo: 'SAIDA',
        quantidade: item.getQuantidadeUtilizada(),
        origem: this.getOrigemEstoque(),
      }).aplicar(conexao);
      if (resultado !== 'APLICADA') motivo = 'estoque';
    }
    if (motivo !== 'ok') {
      const mensagens: Record<string, string> = {
        categoria: 'Só é permitido incluir alimentos no cardápio.',
        estoque: 'Estoque insuficiente para a quantidade informada.',
        produto: 'Alimento inválido: não cadastrado.',
      };
      throw new ErroValidacao('Não foi possível incluir o item.', { [`item.${indice}.produtoId`]: mensagens[motivo] });
    }
    await new CardapioDiarioDAO(conexao).inserirItem(this.id!, item.getProdutoId(), item.getQuantidadeUtilizada());
  }

  /** Devolve ao estoque os alimentos usados no cardápio (estorno), antes de apagar os itens antigos. */
  static async estornarEstoque(conexao: ExecutorSQL, cardapioId: number): Promise<void> {
    const itens = await new CardapioDiarioDAO(conexao).listarItens(cardapioId);
    for (const item of itens) {
      await new MovimentacaoEstoque({
        produtoId: item.produtoId,
        tipo: 'ENTRADA',
        quantidade: item.quantidadeUtilizada,
        origem: `Estorno: cardápio #${cardapioId}`,
      }).aplicar(conexao);
    }
  }

  static async consultar(conexao: ExecutorSQL, filtro: FiltroCardapio): Promise<CardapioRegistro[]> {
    return new CardapioDiarioDAO(conexao).consultar(filtro);
  }
}

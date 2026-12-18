import * as vscode from 'vscode';
import type { ChatAdapterId } from '../shared/types';

export interface ChatSendRequest {
  /** Short instruction typed into the chat input. */
  message: string;
  /** The full task brief, attached to the conversation as a file. */
  briefUri: vscode.Uri;
}

export interface ChatSendResult {
  mode: 'auto' | 'manual';
  detail?: string;
}

export interface ChatAdapterStatus {
  installed: boolean;
  /** True when every command needed for fully automatic sending exists. */
  autoSendSupported: boolean;
  missingCommands: string[];
}

export interface ChatAdapter {
  readonly id: ChatAdapterId;
  readonly label: string;
  status(): Promise<ChatAdapterStatus>;
  send(request: ChatSendRequest, options: { autoSend: boolean }): Promise<ChatSendResult>;
  /** Ask the chat to stop the reply it is generating. True when the stop command ran. */
  interrupt?(): Promise<boolean>;
  /** Type a message into the current conversation (no new conversation) and send it. True when sent. */
  sendStopMessage?(text: string): Promise<boolean>;
  /** Bring the chat panel to the front. */
  focusChat?(): Promise<void>;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Sends tasks to the Google Antigravity chat panel (extension `google.google-antigravity`).
 *
 * Automatic mode uses the same command sequence Antigravity itself uses for "fix problems":
 *   antigravity.startNewConversation → antigravity.addContext(text, {type:'file'}) → antigravity.triggerSend
 * `addContext` and `triggerSend` are undocumented, so we check that they exist first and fall back to a
 * semi-automatic flow (attach the brief + copy the message to the clipboard) when they are missing or fail.
 */
export class AntigravityChatAdapter implements ChatAdapter {
  readonly id = 'antigravity' as const;
  readonly label = 'Antigravity 채팅';

  static readonly EXTENSION_ID = 'google.google-antigravity';
  static readonly CMD_NEW = 'antigravity.startNewConversation';
  static readonly CMD_ADD_CONTEXT = 'antigravity.addContext';
  static readonly CMD_SEND = 'antigravity.triggerSend';
  static readonly CMD_ADD_FILE = 'antigravity.addFileToChat';
  static readonly CMD_FOCUS = 'antigravity.toggleChatFocus';
  static readonly CMD_INTERRUPT = 'antigravity.dynamic.interruptAgent';

  constructor(
    private readonly log: (message: string) => void,
    /** Test hook: pretend these commands do not exist. */
    private readonly hiddenCommands: string[] = [],
  ) {}

  private async activate(): Promise<boolean> {
    const ext = vscode.extensions.getExtension(AntigravityChatAdapter.EXTENSION_ID);
    if (!ext) {
      return false;
    }
    if (!ext.isActive) {
      try {
        await ext.activate();
      } catch (error) {
        this.log(`Antigravity 확장을 활성화하지 못했습니다: ${String(error)}`);
      }
    }
    return true;
  }

  private async availableCommands(): Promise<Set<string>> {
    const all = await vscode.commands.getCommands(true);
    return new Set(all.filter((c) => c.startsWith('antigravity.') && !this.hiddenCommands.includes(c)));
  }

  async status(): Promise<ChatAdapterStatus> {
    const hasExtension = await this.activate();
    const commands = await this.availableCommands();
    const needed = [AntigravityChatAdapter.CMD_NEW, AntigravityChatAdapter.CMD_ADD_CONTEXT, AntigravityChatAdapter.CMD_SEND];
    const missingCommands = needed.filter((c) => !commands.has(c));
    return {
      installed: hasExtension || commands.has(AntigravityChatAdapter.CMD_NEW),
      autoSendSupported: missingCommands.length === 0,
      missingCommands,
    };
  }

  async send(request: ChatSendRequest, options: { autoSend: boolean }): Promise<ChatSendResult> {
    const status = await this.status();
    if (options.autoSend && status.autoSendSupported) {
      try {
        await vscode.commands.executeCommand(AntigravityChatAdapter.CMD_NEW);
        await sleep(800);
        await vscode.commands.executeCommand(AntigravityChatAdapter.CMD_ADD_CONTEXT, request.message, {
          type: 'file',
          uri: request.briefUri.toString(),
        });
        await sleep(400);
        await vscode.commands.executeCommand(AntigravityChatAdapter.CMD_SEND);
        return { mode: 'auto' };
      } catch (error) {
        this.log(`Antigravity 자동 전송 실패 → 반자동으로 전환: ${String(error)}`);
        return this.sendManual(request, status, `자동 전송 실패: ${String(error)}`);
      }
    }
    const why = !options.autoSend
      ? '자동 전송이 꺼져 있습니다.'
      : !status.installed
        ? 'Antigravity 확장을 찾을 수 없습니다.'
        : `자동 전송에 필요한 명령이 없습니다(${status.missingCommands.join(', ')}).`;
    return this.sendManual(request, status, why);
  }

  async interrupt(): Promise<boolean> {
    const commands = await this.availableCommands();
    if (!commands.has(AntigravityChatAdapter.CMD_INTERRUPT)) {
      return false;
    }
    try {
      await vscode.commands.executeCommand(AntigravityChatAdapter.CMD_INTERRUPT);
      return true;
    } catch (error) {
      this.log(`Antigravity 답변 중지 명령 실패: ${String(error)}`);
      return false;
    }
  }

  async focusChat(): Promise<void> {
    await Promise.resolve(vscode.commands.executeCommand(AntigravityChatAdapter.CMD_FOCUS)).then(undefined, () => undefined);
  }

  async sendStopMessage(text: string): Promise<boolean> {
    const commands = await this.availableCommands();
    if (!commands.has(AntigravityChatAdapter.CMD_ADD_CONTEXT) || !commands.has(AntigravityChatAdapter.CMD_SEND)) {
      return false;
    }
    try {
      await vscode.commands.executeCommand(AntigravityChatAdapter.CMD_ADD_CONTEXT, text);
      await sleep(400);
      await vscode.commands.executeCommand(AntigravityChatAdapter.CMD_SEND);
      return true;
    } catch (error) {
      this.log(`Antigravity 중지 메시지 전송 실패: ${String(error)}`);
      return false;
    }
  }

  /** Semi-automatic: open a new conversation with the brief attached and put the message on the clipboard. */
  private async sendManual(request: ChatSendRequest, status: ChatAdapterStatus, why: string): Promise<ChatSendResult> {
    if (!status.installed) {
      throw new Error('Antigravity 확장을 찾을 수 없어 채팅창으로 보낼 수 없습니다.');
    }
    const commands = await this.availableCommands();
    let attached = false;
    if (commands.has(AntigravityChatAdapter.CMD_NEW)) {
      await vscode.commands.executeCommand(AntigravityChatAdapter.CMD_NEW).then(undefined, () => undefined);
      await sleep(600);
    }
    if (commands.has(AntigravityChatAdapter.CMD_ADD_CONTEXT)) {
      attached = await Promise.resolve(
        vscode.commands.executeCommand(AntigravityChatAdapter.CMD_ADD_CONTEXT, { type: 'file', uri: request.briefUri.toString() }),
      ).then(
        () => true,
        () => false,
      );
    }
    if (!attached && commands.has(AntigravityChatAdapter.CMD_ADD_FILE)) {
      attached = await Promise.resolve(vscode.commands.executeCommand(AntigravityChatAdapter.CMD_ADD_FILE, request.briefUri)).then(
        () => true,
        () => false,
      );
    }
    const clipboardText = attached ? request.message : `${request.message}\n\n작업 지시서 파일: ${vscode.workspace.asRelativePath(request.briefUri)}`;
    await vscode.env.clipboard.writeText(clipboardText);
    if (!attached) {
      await vscode.window.showTextDocument(request.briefUri, { preview: true, preserveFocus: true }).then(undefined, () => undefined);
    }
    void vscode.window
      .showInformationMessage(
        `Agent Teams: ${why} Antigravity 채팅창을 클릭하고 Ctrl+V(붙여넣기) 후 Enter를 눌러 주세요.`,
        '채팅창 열기',
      )
      .then((choice) => {
        if (choice) {
          void vscode.commands.executeCommand(AntigravityChatAdapter.CMD_FOCUS).then(undefined, () => undefined);
        }
      });
    return { mode: 'manual', detail: why };
  }
}

/**
 * Opens the Antigravity chat and its model picker so the user can switch the model by hand
 * (the extension cannot choose it). The picker command only works while the chat has focus,
 * so the chat view is focused first; when the picker cannot be opened, the chat stays focused.
 */
export async function openAntigravityModelPicker(log: (message: string) => void): Promise<void> {
  const run = (command: string) => Promise.resolve(vscode.commands.executeCommand(command)).then(
    () => true,
    () => false,
  );
  if (!(await run('antigravity.panel.focus'))) {
    await run(AntigravityChatAdapter.CMD_FOCUS);
  }
  await sleep(300);
  if (!(await run('antigravity.dynamic.toggleModelSelector'))) {
    log('Antigravity 모델 선택 창을 열지 못했습니다. 채팅창 아래쪽의 모델 이름을 눌러 직접 바꿔 주세요.');
    void vscode.window.showInformationMessage('Agent Teams: Antigravity 채팅창 아래쪽의 모델 이름을 눌러 모델을 바꿔 주세요.');
  }
}

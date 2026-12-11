declare module '*?worker&url' {
  const url: string;
  export default url;
}

declare module '*?worker' {
  class ViteWorker extends Worker {
    constructor(options?: WorkerOptions);
  }
  export default ViteWorker;
}

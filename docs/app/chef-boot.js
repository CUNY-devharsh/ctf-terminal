/* Starts CyberChef's own worker, cyberchef/ChefWorker.js, without changing it.
   This file adds one thing. When a request fails inside CyberChef and no answer
   comes back, it sends the answer, so the terminal never waits forever.
   The address of the cyberchef folder comes after the # of this worker's address. */

self.addEventListener("unhandledrejection", (event) => {
    const reason = event.reason;
    self.postMessage({ action: "workerFailure", data: { error: String(reason && reason.message ? reason.message : reason) } });
});

importScripts(decodeURIComponent(self.location.hash.slice(1)) + "/ChefWorker.js");

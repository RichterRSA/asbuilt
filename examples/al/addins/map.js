// A parcel map for the Parcel Tracker page: it raises MapReady when loaded and ParcelPicked when a pin is clicked.
function init() {
  Microsoft.Dynamics.NAV.InvokeExtensibilityMethod("MapReady", []);
}

function ShowParcels(data) {
  document.getElementById("controlAddIn").textContent = JSON.stringify(data);
}

function pick(parcelNo) {
  Microsoft.Dynamics.NAV.InvokeExtensibilityMethod("ParcelPicked", [parcelNo]);
}

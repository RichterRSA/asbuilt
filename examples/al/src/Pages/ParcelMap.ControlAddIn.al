controladdin "Parcel Map"
{
    Scripts = 'addins/map.js';
    RequestedHeight = 300;

    event MapReady();
    event ParcelPicked(ParcelNo: Code[20]);

    procedure ShowParcels(Data: JsonArray);
}
